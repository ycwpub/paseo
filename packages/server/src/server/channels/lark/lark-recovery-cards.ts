import { randomUUID } from "node:crypto";
import type {
  RecoveryAction,
  RecoveryModel,
  RecoveryRestoration,
} from "@getpaseo/protocol/confirmed-recovery-messages";
import type { AgentManager } from "../../agent/agent-manager.js";
import type { LarkInteractionBinding } from "./lark-interaction-service.js";
import type { LarkCardAction, LarkCardActionResult } from "./lark-transport-types.js";

export type LarkRecoveryManager = Pick<
  AgentManager,
  | "getAgent"
  | "listAgentRecoveryActions"
  | "getAgentRecoveryModels"
  | "getAgentRecoveryAction"
  | "getAgentRecoveryRestoration"
  | "confirmAgentRecoveryAction"
>;
interface Ports {
  manager: LarkRecoveryManager;
  token(botId: string): string | undefined;
  isAuthorized(
    binding: LarkInteractionBinding,
    deliveryId: string,
    messageId: string | null,
  ): boolean;
  send(
    binding: LarkInteractionBinding,
    card: unknown,
    deliveryId: string,
  ): Promise<{ messageId: string | null }>;
}
interface Entry {
  key: string;
  binding: LarkInteractionBinding;
  token: string;
  deliveryId: string;
  expiresAt: number;
  messageId: string | null;
  actions: Map<string, RecoveryAction>;
  nonces: Map<string, string>;
  attemptedId: string | null;
}
const labels = { wait: "继续等待", once: "一次性换模型", fixed: "固定模型" };
const statuses = {
  offered: "可选择",
  intent: "操作已记录，原生接受待确认",
  waiting: "继续等待中",
  accepted: "原生已接受",
  expired: "操作已过期",
  unknown: "结果未知，请手动核对",
  error: "操作失败",
};
const restorations = {
  pending: "恢复待确认",
  restored: "原模型已恢复",
  failed: "原模型恢复失败",
  lost: "恢复所有权已失效",
};
const result = (
  type: LarkCardActionResult["toast"]["type"],
  content: string,
): LarkCardActionResult => ({ toast: { type, content } });
function sameAction(left: RecoveryAction, right: RecoveryAction) {
  return (
    left.actionId === right.actionId &&
    left.agentId === right.agentId &&
    left.runtimeGeneration === right.runtimeGeneration &&
    left.turnId === right.turnId &&
    left.pendingToken === right.pendingToken &&
    left.requestVersion === right.requestVersion &&
    left.kind === right.kind &&
    left.modelId === right.modelId &&
    left.policy.revision === right.policy.revision &&
    left.policy.modelId === right.policy.modelId &&
    left.policy.source === right.policy.source
  );
}
function receipt(action: RecoveryAction | null, restoration: RecoveryRestoration | null) {
  const incomplete = action?.status === "accepted" && Boolean(action.error);
  const cleanAcceptance = action?.status === "accepted" && !action.error && !restoration?.error;
  const cues = [action ? statuses[action.status] : "结果未确认，请在 Paseo 手动核对"];
  if (incomplete) cues.push("后续处理未完成，请手动核对；不会重复执行");
  if (restoration) cues.push(restorations[restoration.status]);
  if (restoration?.error) cues.push("恢复核验出现异常，请手动核对");
  return result(cleanAcceptance ? "success" : "info", cues.join("；"));
}
const effects = {
  once: "仅本次更换，结束后单独核验恢复",
  fixed: "持久保存模型选择",
  wait: "保留模型配置",
};
function cardElements(entry: Entry, models: RecoveryModel[]): unknown[] {
  const elements: unknown[] = [
    {
      tag: "markdown",
      content: "当前运行恢复：请明确选择并确认。一次性更换不改永久配置；固定模型将持久保存。",
    },
  ];
  for (const [nonce, action] of entry.actions) {
    const model = models.find((item) => item.id === action.modelId);
    elements.push(
      {
        tag: "markdown",
        content: `${labels[action.kind]} · ${model ? `${model.label} (${model.id})` : "保留当前模型"} · 原配置：${action.policy.modelId ?? "Provider 默认"} · ${action.policy.source} · ${statuses[action.status]}`,
      },
      {
        tag: "button",
        text: { tag: "plain_text", content: labels[action.kind] },
        confirm: {
          title: { tag: "plain_text", content: "确认恢复操作" },
          text: { tag: "plain_text", content: effects[action.kind] },
        },
        behaviors: [
          { type: "callback", value: { kind: "paseo_recovery", nonce, actionId: action.actionId } },
        ],
      },
      {
        tag: "button",
        text: { tag: "plain_text", content: "手动核对" },
        behaviors: [
          {
            type: "callback",
            value: {
              kind: "paseo_recovery",
              nonce,
              actionId: action.actionId,
              operation: "reconcile",
            },
          },
        ],
      },
    );
  }
  return elements;
}

/** Transient card authorization only; native recovery and durable identity stay in AgentManager. */
export class LarkRecoveryCards {
  private readonly entries = new Map<string, Entry>();
  private readonly nonces = new Map<string, Entry>();
  constructor(private readonly ports: Ports) {}

  private drop(entry: Entry) {
    this.entries.delete(entry.key);
    for (const nonce of entry.nonces.keys()) this.nonces.delete(nonce);
  }
  private prune() {
    for (const entry of this.entries.values()) {
      if (
        Date.now() >= entry.expiresAt ||
        this.ports.token(entry.binding.botId) !== entry.token ||
        !this.ports.isAuthorized(entry.binding, entry.deliveryId, entry.messageId)
      )
        this.drop(entry);
    }
  }
  private assert(entry: Entry, actionId?: string) {
    const binding = entry.binding;
    if (
      this.entries.get(entry.key) !== entry ||
      Date.now() >= entry.expiresAt ||
      this.ports.token(binding.botId) !== entry.token ||
      !this.ports.isAuthorized(binding, entry.deliveryId, entry.messageId) ||
      !(binding.sourceMessageId || binding.replyMessageId) ||
      !this.ports.manager.getAgent(binding.agentId)
    )
      throw new Error("Recovery conversation expired");
    if (actionId) {
      const issued = [...entry.actions.values()].find((action) => action.actionId === actionId);
      const current = this.ports.manager.getAgentRecoveryAction(binding.agentId, actionId);
      if (
        !issued ||
        !current ||
        !sameAction(issued, current) ||
        current.status === "expired" ||
        current.status === "error"
      )
        throw new Error("Recovery action expired");
    }
  }
  private replaceOffers(binding: LarkInteractionBinding, ids: string[]) {
    for (const entry of this.entries.values()) {
      if (entry.binding.agentId !== binding.agentId || entry.binding.botId !== binding.botId)
        continue;
      if (
        !entry.attemptedId &&
        [...entry.actions.values()].some((action) => !ids.includes(action.actionId))
      )
        this.drop(entry);
    }
  }

  async publish(original: LarkInteractionBinding): Promise<void> {
    this.prune();
    const binding: LarkInteractionBinding = {
      botId: original.botId,
      appId: original.appId,
      chatId: original.chatId,
      userOpenId: original.userOpenId,
      agentId: original.agentId,
      sourceMessageId: original.sourceMessageId,
      replyMessageId: original.replyMessageId,
    };
    const token = this.ports.token(binding.botId);
    if (!token) return;
    const live = () =>
      this.ports.token(binding.botId) === token &&
      Boolean(binding.sourceMessageId || binding.replyMessageId) &&
      this.ports.isAuthorized(binding, "", null) &&
      Boolean(this.ports.manager.getAgent(binding.agentId));
    if (!live()) return;
    const actions = await this.ports.manager.listAgentRecoveryActions(binding.agentId);
    if (!live()) return;
    const offered = actions.filter(
      (action) =>
        action.agentId === binding.agentId &&
        action.status === "offered" &&
        action.expiresAt > Date.now(),
    );
    const ids = offered.map((action) => action.actionId).sort();
    this.replaceOffers(binding, ids);
    if (!offered.length || !live()) return;
    const models = await this.ports.manager.getAgentRecoveryModels(binding.agentId);
    if (!live()) return;
    const choices = offered.filter(
      (action) => action.kind === "wait" || models.some((model) => model.id === action.modelId),
    );
    if (!choices.length) return;
    const key = JSON.stringify([binding, token, ids]);
    if (this.entries.has(key)) return;
    if (this.nonces.size + choices.length > 512) throw new Error("Recovery card capacity reached");
    const entry: Entry = {
      key,
      binding,
      token,
      deliveryId: `recovery:${randomUUID()}`,
      expiresAt: Math.min(Date.now() + 10 * 60_000, ...choices.map((action) => action.expiresAt)),
      messageId: null,
      actions: new Map(),
      nonces: new Map(),
      attemptedId: null,
    };
    for (const action of choices) {
      const nonce = randomUUID();
      entry.actions.set(nonce, { ...action, policy: { ...action.policy } });
      entry.nonces.set(nonce, action.actionId);
      this.nonces.set(nonce, entry);
    }
    this.entries.set(key, entry);
    const elements = cardElements(entry, models);
    try {
      for (const action of choices) this.assert(entry, action.actionId);
      const sent = await this.ports.send(
        binding,
        { schema: "2.0", body: { elements } },
        entry.deliveryId,
      );
      // A late publication cannot install a message identity after ownership loss.
      for (const action of choices) this.assert(entry, action.actionId);
      if (!sent.messageId) throw new Error("Recovery message unavailable");
      entry.messageId = sent.messageId;
      this.assert(entry);
    } catch (error) {
      this.drop(entry);
      throw error;
    }
  }

  async handleAction(botId: string, event: LarkCardAction): Promise<LarkCardActionResult> {
    this.prune();
    const nonce = typeof event.value.nonce === "string" ? event.value.nonce : "";
    const entry = this.nonces.get(nonce);
    const issued = entry?.actions.get(nonce);
    if (!entry || !issued || event.value.kind !== "paseo_recovery")
      return result("error", "恢复操作已过期");
    const b = entry.binding;
    if (
      botId !== b.botId ||
      event.appId !== b.appId ||
      event.chatId !== b.chatId ||
      event.userOpenId !== b.userOpenId ||
      !entry.messageId ||
      event.messageId !== entry.messageId ||
      event.value.actionId !== issued.actionId
    )
      return result("error", "恢复操作不属于当前会话");
    const id = entry.attemptedId ?? issued.actionId;
    try {
      this.assert(entry, id);
      if (entry.attemptedId || event.value.operation === "reconcile") {
        this.assert(entry, id);
        const action = this.ports.manager.getAgentRecoveryAction(b.agentId, id);
        this.assert(entry, id);
        const restoration = this.ports.manager.getAgentRecoveryRestoration(b.agentId, id);
        this.assert(entry, id);
        return receipt(action, restoration);
      }
      if (this.ports.manager.getAgentRecoveryAction(b.agentId, id)?.status !== "offered")
        return result("error", "恢复操作不再可用");
      // Consume the whole offered request before await, including ambiguous failures.
      entry.attemptedId = id;
      const context = {
        actor: {
          clientId: `lark:${event.appId}:${event.userOpenId}`,
          sessionId: `lark:${event.chatId}`,
        },
        assertAuthorized: () => this.assert(entry, id),
      };
      context.assertAuthorized();
      const action = await this.ports.manager.confirmAgentRecoveryAction(b.agentId, id, context);
      context.assertAuthorized();
      const restoration = this.ports.manager.getAgentRecoveryRestoration(b.agentId, id);
      context.assertAuthorized();
      return receipt(action, restoration);
    } catch {
      return result("error", "恢复结果未确认或会话已过期，请手动核对；不会自动重试");
    }
  }
  closeBot(botId: string) {
    for (const entry of this.entries.values()) if (entry.binding.botId === botId) this.drop(entry);
  }
  closeMessage(botId: string, appId: string, chatId: string, messageId: string) {
    for (const entry of this.entries.values()) {
      const b = entry.binding;
      if (
        b.botId === botId &&
        b.appId === appId &&
        b.chatId === chatId &&
        [entry.messageId, b.sourceMessageId, b.replyMessageId].includes(messageId)
      )
        this.drop(entry);
    }
  }
  close() {
    this.entries.clear();
    this.nonces.clear();
  }
}
