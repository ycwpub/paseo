import { randomUUID } from "node:crypto";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInteractionBinding } from "./lark-interaction-service.js";
import { LarkDispatchService, type LarkDispatchIntent } from "./lark-dispatch-service.js";
import type { LarkCardAction, LarkCardActionResult } from "./lark-transport-types.js";

/** 派单卡片绑定在 LarkInteractionBinding 之上额外携带发送所需的渠道配置。 */
export interface LarkDispatchCardBinding extends LarkInteractionBinding {
  config?: StoredLarkChannelConfig;
}

/** publish 的返回：dispatchId 与 capability 由 reporter 宿主持有，用于驱动 accept/complete。 */
export interface LarkDispatchPublishResult {
  dispatchId: string;
  capability: string;
}

interface Ports {
  dispatchService: LarkDispatchService;
  token(botId: string): string | undefined;
  isAuthorized(
    binding: LarkDispatchCardBinding,
    deliveryId: string,
    messageId: string | null,
  ): boolean;
  send(
    binding: LarkDispatchCardBinding,
    card: unknown,
    deliveryId: string,
  ): Promise<{ messageId: string | null }>;
  now?: () => number;
}

interface Entry {
  key: string;
  binding: LarkDispatchCardBinding;
  token: string;
  deliveryId: string;
  expiresAt: number;
  messageId: string | null;
  nonce: string;
  dispatchId: string;
  capability: string;
  consumed: boolean;
}

function result(
  type: LarkCardActionResult["toast"]["type"],
  content: string,
): LarkCardActionResult {
  return { toast: { type, content } };
}

function entryKey(binding: LarkDispatchCardBinding, token: string, taskId: string): string {
  return JSON.stringify([
    binding.botId,
    binding.appId,
    binding.chatId,
    binding.userOpenId,
    binding.agentId,
    token,
    taskId,
  ]);
}

function button(entry: Entry): unknown {
  return {
    tag: "button",
    text: { tag: "plain_text", content: "确认已处理" },
    type: "primary",
    behaviors: [
      {
        type: "callback",
        value: {
          kind: "paseo_dispatch",
          nonce: entry.nonce,
          dispatchId: entry.dispatchId,
          operation: "confirm",
        },
      },
    ],
  };
}

function cardElements(entry: Entry): unknown[] {
  return [
    { tag: "markdown", content: "已为你派发新任务，处理完成后请点击下方按钮确认。" },
    button(entry),
  ];
}

/**
 * 派单任务卡：临时 nonce 授权展示派单任务，持久派单意图写入 LarkDispatchService。
 *
 * 边界说明：accept/complete 需要 capability（reporter 宿主持有，HMAC 绑定 reporter principal）。
 * 卡片按钮不持有 capability，因此**不**驱动派单状态机，只做轻量的人类确认回执（consumed 去重）。
 * 真正的 accept/complete 由持 capability 的 reporter 宿主调用 service 完成。
 */
export class LarkDispatchCards {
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
    original: LarkDispatchCardBinding,
    intent: LarkDispatchIntent,
  ): Promise<LarkDispatchPublishResult | null> {
    this.prune();
    const binding: LarkDispatchCardBinding = {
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
    if (!token) return null;
    const live = () =>
      this.ports.token(binding.botId) === token &&
      Boolean(binding.sourceMessageId || binding.replyMessageId) &&
      this.ports.isAuthorized(binding, "", null);
    if (!live()) return null;
    // 以 taskId 作为幂等键：同一 binding + 任务只登记并派发一次任务卡。
    const key = entryKey(binding, token, intent.taskId);
    const existing = this.entries.get(key);
    if (existing) return { dispatchId: existing.dispatchId, capability: existing.capability };
    if (this.nonces.size + 1 > 512) throw new Error("Lark dispatch capacity reached");
    // 先冻结 reporter principal/session/returnAddress + target + taskId，再投递任务卡。
    const { dispatchId, capability } = this.ports.dispatchService.register(intent);
    const entry: Entry = {
      key,
      binding,
      token,
      deliveryId: `dispatch:${randomUUID()}`,
      expiresAt: this.now() + 10 * 60_000,
      messageId: null,
      nonce: randomUUID(),
      dispatchId,
      capability,
      consumed: false,
    };
    this.entries.set(key, entry);
    this.nonces.set(entry.nonce, entry);
    try {
      const delivered = await this.ports.dispatchService.deliver(dispatchId, () =>
        this.ports.send(
          binding,
          { schema: "2.0", body: { elements: cardElements(entry) } },
          entry.deliveryId,
        ),
      );
      entry.messageId = delivered.messageId;
      if (!this.assert(entry)) throw new Error("Dispatch conversation expired");
      return { dispatchId, capability };
    } catch (error) {
      this.drop(entry);
      throw error;
    }
  }

  async handleAction(botId: string, event: LarkCardAction): Promise<LarkCardActionResult> {
    this.prune();
    const nonce = typeof event.value.nonce === "string" ? event.value.nonce : "";
    const entry = this.nonces.get(nonce);
    if (!entry || event.value.kind !== "paseo_dispatch")
      return result("error", "派单请求已过期或不可用");
    const binding = entry.binding;
    if (
      botId !== binding.botId ||
      event.appId !== binding.appId ||
      event.chatId !== binding.chatId ||
      event.userOpenId !== binding.userOpenId ||
      !entry.messageId ||
      event.messageId !== entry.messageId
    )
      return result("error", "派单请求不属于当前会话");
    if (
      entry.dispatchId !==
      (typeof event.value.dispatchId === "string" ? event.value.dispatchId : "")
    )
      return result("error", "派单请求不属于当前会话");
    const operation = event.value.operation;
    if (operation !== "confirm") return result("error", "无效的操作类型");
    try {
      if (!this.assert(entry)) return result("error", "派单请求已过期");
      if (entry.consumed) return result("error", "已处理过派单请求");
      // 操作者身份只信任官方回调携带的身份，绝不从按钮 value 自报。
      const operatorId = event.userUnionId ?? event.userOpenId;
      if (!operatorId) return result("error", "无法确认操作者身份");
      entry.consumed = true;
      // 仅记录人类确认回执；不改派单状态机。accept/complete 由持 capability 的 reporter 驱动。
      return result("success", "已确认处理");
    } catch {
      return result("error", "派单处理失败，请稍后重试");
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
}
