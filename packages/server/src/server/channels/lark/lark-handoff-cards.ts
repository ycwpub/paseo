import { randomUUID } from "node:crypto";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInteractionBinding } from "./lark-interaction-service.js";
import {
  LarkHumanHandoffService,
  type LarkHandoffRecord,
  type LarkHandoffSnapshot,
  type LarkHandoffTarget,
} from "./lark-human-handoff-service.js";
import type { LarkCardAction, LarkCardActionResult } from "./lark-transport-types.js";

/** 转人工卡片绑定在 LarkInteractionBinding 之上额外携带发送所需的渠道配置。 */
export interface LarkHandoffCardBinding extends LarkInteractionBinding {
  config?: StoredLarkChannelConfig;
}

type HandoffOperation = "confirm" | "cancel";

interface Ports {
  handoffService: LarkHumanHandoffService;
  token(botId: string): string | undefined;
  isAuthorized(
    binding: LarkHandoffCardBinding,
    deliveryId: string,
    messageId: string | null,
  ): boolean;
  send(
    binding: LarkHandoffCardBinding,
    card: unknown,
    deliveryId: string,
  ): Promise<{ messageId: string | null }>;
  now?: () => number;
}

interface Entry {
  key: string;
  binding: LarkHandoffCardBinding;
  token: string;
  deliveryId: string;
  expiresAt: number;
  messageId: string | null;
  nonce: string;
  handoffId: string;
  consumed: boolean;
}

function result(
  type: LarkCardActionResult["toast"]["type"],
  content: string,
): LarkCardActionResult {
  return { toast: { type, content } };
}

function entryKey(binding: LarkInteractionBinding, token: string, handoffId: string): string {
  return JSON.stringify([
    binding.botId,
    binding.appId,
    binding.chatId,
    binding.userOpenId,
    binding.agentId,
    token,
    handoffId,
  ]);
}

function button(entry: Entry, label: string, operation: HandoffOperation): unknown {
  return {
    tag: "button",
    text: { tag: "plain_text", content: label },
    type: operation === "confirm" ? "primary" : "default",
    behaviors: [
      {
        type: "callback",
        value: {
          kind: "paseo_handoff",
          nonce: entry.nonce,
          handoffId: entry.handoffId,
          operation,
        },
      },
    ],
  };
}

function cardElements(entry: Entry): unknown[] {
  return [
    { tag: "markdown", content: "是否需要转接人工处理？确认后将为你转接人工客服。" },
    {
      tag: "column_set",
      columns: [
        {
          tag: "column",
          width: "weighted",
          weight: 1,
          elements: [button(entry, "确认转人工", "confirm")],
        },
        {
          tag: "column",
          width: "weighted",
          weight: 1,
          elements: [button(entry, "取消", "cancel")],
        },
      ],
    },
  ];
}

/** 转人工确认卡片：临时 nonce 授权，持久转人工意图写入 LarkHumanHandoffService。 */
export class LarkHandoffCards {
  private readonly entries = new Map<string, Entry>();
  private readonly nonces = new Map<string, Entry>();
  private readonly now: () => number;

  constructor(private readonly ports: Ports) {
    this.now = ports.now ?? Date.now;
  }

  private drop(entry: Entry): void {
    this.entries.delete(entry.key);
    this.nonces.delete(entry.nonce);
  }

  private prune(): void {
    for (const entry of this.entries.values()) {
      if (
        this.now() >= entry.expiresAt ||
        this.ports.token(entry.binding.botId) !== entry.token ||
        !this.ports.isAuthorized(entry.binding, entry.deliveryId, entry.messageId)
      )
        this.drop(entry);
    }
  }

  private assert(entry: Entry): boolean {
    const binding = entry.binding;
    return (
      this.entries.get(entry.key) === entry &&
      this.now() < entry.expiresAt &&
      this.ports.token(binding.botId) === entry.token &&
      this.ports.isAuthorized(binding, entry.deliveryId, entry.messageId) &&
      Boolean(binding.sourceMessageId || binding.replyMessageId)
    );
  }

  async publish(
    original: LarkHandoffCardBinding,
    snapshot: LarkHandoffSnapshot,
    target: LarkHandoffTarget,
  ): Promise<void> {
    this.prune();
    const binding: LarkHandoffCardBinding = {
      botId: original.botId,
      appId: original.appId,
      chatId: original.chatId,
      userOpenId: original.userOpenId,
      agentId: original.agentId,
      sourceMessageId: original.sourceMessageId,
      replyMessageId: original.replyMessageId,
      config: original.config,
    };
    const token = this.ports.token(binding.botId);
    if (!token) return;
    const live = () =>
      this.ports.token(binding.botId) === token &&
      Boolean(binding.sourceMessageId || binding.replyMessageId) &&
      this.ports.isAuthorized(binding, "", null);
    if (!live()) return;
    // 先登记转人工意图，再发送确认卡片；登记失败则不发卡片。
    const { handoffId } = this.ports.handoffService.prepare(snapshot, target);
    const key = entryKey(binding, token, handoffId);
    if (this.entries.has(key)) return;
    if (this.nonces.size + 1 > 512) throw new Error("Lark handoff capacity reached");
    const entry: Entry = {
      key,
      binding,
      token,
      deliveryId: `handoff:${randomUUID()}`,
      expiresAt: this.now() + 10 * 60_000,
      messageId: null,
      nonce: randomUUID(),
      handoffId,
      consumed: false,
    };
    this.entries.set(key, entry);
    this.nonces.set(entry.nonce, entry);
    try {
      const sent = await this.ports.send(
        binding,
        { schema: "2.0", body: { elements: cardElements(entry) } },
        entry.deliveryId,
      );
      if (!sent.messageId) throw new Error("Handoff message unavailable");
      entry.messageId = sent.messageId;
      if (!this.assert(entry)) throw new Error("Handoff conversation expired");
    } catch (error) {
      this.drop(entry);
      throw error;
    }
  }

  async handleAction(botId: string, event: LarkCardAction): Promise<LarkCardActionResult> {
    this.prune();
    const nonce = typeof event.value.nonce === "string" ? event.value.nonce : "";
    const entry = this.nonces.get(nonce);
    if (!entry || event.value.kind !== "paseo_handoff")
      return result("error", "转人工请求已过期或不可用");
    const binding = entry.binding;
    if (
      botId !== binding.botId ||
      event.appId !== binding.appId ||
      event.chatId !== binding.chatId ||
      event.userOpenId !== binding.userOpenId ||
      !entry.messageId ||
      event.messageId !== entry.messageId
    )
      return result("error", "转人工请求不属于当前会话");
    if (
      entry.handoffId !== (typeof event.value.handoffId === "string" ? event.value.handoffId : "")
    )
      return result("error", "转人工请求不属于当前会话");
    const operation = event.value.operation;
    if (operation !== "confirm" && operation !== "cancel") return result("error", "无效的操作类型");
    try {
      if (!this.assert(entry)) return result("error", "转人工请求已过期");
      if (entry.consumed) return result("error", "已处理过转人工请求");
      if (operation === "cancel") {
        entry.consumed = true;
        this.ports.handoffService.cancel(entry.handoffId);
        return result("success", "已取消转人工");
      }
      // 操作者身份只信任官方回调携带的身份，绝不从按钮 value 自报。
      const operatorId = event.userUnionId ?? event.userOpenId;
      if (!operatorId) return result("error", "无法确认操作者身份");
      entry.consumed = true;
      this.ports.handoffService.confirm(entry.handoffId, operatorId);
      return result("success", "已为你转接人工");
    } catch {
      return result("error", "转人工处理失败，请稍后重试");
    }
  }

  closeBot(botId: string): void {
    for (const entry of this.entries.values()) if (entry.binding.botId === botId) this.drop(entry);
  }

  closeMessage(botId: string, appId: string, chatId: string, messageId: string): void {
    for (const entry of this.entries.values()) {
      const binding = entry.binding;
      if (
        binding.botId === botId &&
        binding.appId === appId &&
        binding.chatId === chatId &&
        [entry.messageId, binding.sourceMessageId, binding.replyMessageId].includes(messageId)
      )
        this.drop(entry);
    }
  }

  close(): void {
    this.entries.clear();
    this.nonces.clear();
  }

  /** 只读查询转人工账本，供 App 设置界面展示。 */
  listHandoffs(): LarkHandoffRecord[] {
    return this.ports.handoffService.list();
  }

  getHandoff(handoffId: string): LarkHandoffRecord | null {
    return this.ports.handoffService.get(handoffId);
  }
}
