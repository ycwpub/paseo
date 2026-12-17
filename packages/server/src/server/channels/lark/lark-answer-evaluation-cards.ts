import { createHmac, randomUUID } from "node:crypto";
import type {
  LarkAnswerDelivery,
  LarkAnswerEvaluationRecord,
  LarkAnswerEvaluationService,
  LarkAnswerRating,
  LarkAnswerSchedule,
} from "./lark-answer-evaluation-service.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInteractionBinding } from "./lark-interaction-service.js";
import type {
  LarkCardAction,
  LarkCardActionResult,
  LarkDeliveryGuard,
} from "./lark-transport-types.js";
import type { LarkVoiceSummaryBinding, LarkVoiceSummaryJob } from "./lark-voice-summary-service.js";
import { voiceSummaryCardResult } from "./lark-voice-summary-projection.js";
import { describeLarkApiError } from "./lark-api-request.js";
import {
  answerCard as renderAnswerCard,
  type LarkAnswerCardFormatEntry,
} from "./lark-answer-card-format.js";
import {
  resolveLarkAnswerCardActions,
  parseLarkAnswerCardActions,
  type LarkAnswerCardAction,
} from "@getpaseo/protocol/channel/lark/answer-card-actions";

// Permission, invalid request/target, restricted chat and rejected content have no accepted message.
// Internal errors (e.g. 2200) and unknown codes may have committed the send.
const DEFINITIVE_SEND_REJECTIONS = new Set([
  99991663, 99991668, 99991672, 99991679, 99992361, 99992402, 230001, 230002, 230011, 230013,
  230018, 230019, 230025, 230099, 230110, 232009,
]);

/** 在途/未知标记超过这个时间就不再视为可能已发送，允许补发一次回答卡片。 */
const UNKNOWN_RETRY_MS = 10 * 60_000;

/** 本地取消（进程中断、发布守卫中止）发生在发送之前，飞书侧不可能有消息。 */
function isPreSendCancellation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ((error as { name?: unknown }).name === "AbortError") return true;
  const message = (error as { message?: unknown }).message;
  return (
    typeof message === "string" &&
    /cancell?ed|aborted/iu.test(message) &&
    !/after send/iu.test(message)
  );
}

/** 评价卡片绑定在 LarkInteractionBinding 之上额外携带发送所需的渠道配置。 */
export interface LarkAnswerCardBinding extends LarkInteractionBinding {
  config?: StoredLarkChannelConfig;
  sourceChatId?: string;
  /** Set only for proactive scheduled notifications; conversation cards leave it unset. */
  schedule?: LarkAnswerSchedule;
}

/** 一次最终回答的评价发布目标：绑定到某个调用轮次的回答载体。 */
export interface LarkAnswerEvaluationTarget {
  agentId: string;
  invocationId: string;
  turnId: string;
  delivery: LarkAnswerDelivery;
  carrierId: string;
  /** 最终回答文本，用于按需生成朗读摘要。 */
  answerText: string;
  /** 关闭时仅保留回答账本供语音使用，不发送评价卡片。 */
  cardEnabled?: boolean;
  /** Body on the final card of a multipart answer; answerText remains the complete answer. */
  cardText?: string;
  deliveryId?: string;
}

export type LarkAnswerCardSender = (
  card: Record<string, unknown>,
) => Promise<{ messageId: string | null; threadId: string | null }>;

/** A scheduled result card is owned by scheduleId/runId, not by a received user message. */
export interface LarkScheduledAnswerCardTarget {
  scheduleId: string;
  runId: string;
  agentId: string | null;
  botId: string;
  appId: string;
  chatId: string;
  text: string;
  actions: readonly LarkAnswerCardAction[];
  config: StoredLarkChannelConfig;
}

interface Ports {
  evaluationService: LarkAnswerEvaluationService;
  token(botId: string): string | undefined;
  isAuthorized(
    binding: LarkAnswerCardBinding,
    deliveryId: string,
    messageId: string | null,
  ): boolean;
  send(
    binding: LarkAnswerCardBinding,
    card: unknown,
    deliveryId: string,
    guard?: LarkDeliveryGuard,
  ): Promise<{ messageId: string | null }>;
  publishVoice(
    binding: LarkAnswerCardBinding,
    answerText: string,
    actionId: string,
    answerId: string,
    operator: { principal: string; unionId: string | null; openId: string | null },
    expiresAt?: number,
  ): Promise<LarkVoiceSummaryJob | null>;
  getVoiceBinding?(actionId: string): LarkVoiceSummaryBinding | null;
  getVoiceJob?(actionId: string): LarkVoiceSummaryJob | null;
  cancelVoice?(actionId: string): LarkVoiceSummaryJob | null;
  now?: () => number;
}

interface Entry extends LarkAnswerCardFormatEntry {
  key: string;
  binding: LarkAnswerCardBinding;
  token: string;
  deliveryId: string;
  expiresAt: number;
  voiceExpiresAt?: number;
  messageId: string | null;
  nonce: string;
  carrierId: string;
  consumed: boolean;
  answerText: string;
  cardText: string;
  threadId: string | null;
  actionId: string;
  answerId: string;
  cardState?: "initial" | "form" | LarkAnswerRating;
  voiceStatus?: string;
}

function result(
  type: LarkCardActionResult["toast"]["type"],
  content: string,
): LarkCardActionResult {
  return { toast: { type, content } };
}

function entryKey(binding: LarkAnswerCardBinding, token: string, carrierId: string): string {
  return JSON.stringify([
    binding.botId,
    binding.appId,
    binding.chatId,
    binding.schedule ? "schedule" : "conversation",
    binding.schedule?.scheduleId ?? "",
    binding.schedule?.runId ?? "",
    binding.userOpenId,
    binding.agentId,
    token,
    carrierId,
  ]);
}

function optionalText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function isRating(value: unknown): value is LarkAnswerRating {
  return value === "positive" || value === "progress" || value === "negative";
}

function answerCard(entry: Entry, state: "initial" | "form" | LarkAnswerRating = "initial") {
  entry.cardState = state;
  return renderAnswerCard(entry, state);
}

/** 最终回答评价卡片：临时 nonce 授权，持久评价写入 LarkAnswerEvaluationService。 */
export class LarkAnswerEvaluationCards {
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
      (Boolean(binding.schedule) || Boolean(binding.sourceMessageId || binding.replyMessageId))
    );
  }

  async publish(
    original: LarkAnswerCardBinding,
    answer: LarkAnswerEvaluationTarget,
    guard?: LarkDeliveryGuard,
    sendAnswer?: LarkAnswerCardSender,
  ): Promise<LarkAnswerDelivery | null> {
    this.prune();
    const binding: LarkAnswerCardBinding = {
      botId: original.botId,
      appId: original.appId,
      chatId: original.chatId,
      userOpenId: original.userOpenId,
      agentId: original.agentId,
      sourceMessageId: original.sourceMessageId,
      sourceChatId: original.sourceChatId,
      replyMessageId: original.replyMessageId,
      config: original.config,
    };
    if (
      !(binding.sourceMessageId || binding.replyMessageId) ||
      !this.ports.isAuthorized(binding, "", null)
    ) {
      if (sendAnswer) throw new Error("Lark answer conversation expired");
      return null;
    }
    const answerRecord = this.registerAnswer(binding, answer, sendAnswer);
    if (
      answer.cardEnabled === false ||
      (answerRecord.policySnapshot.answerCardActions !== undefined &&
        parseLarkAnswerCardActions(answerRecord.policySnapshot.answerCardActions).length === 0)
    )
      return null;
    const previous = this.previousDelivery(binding, answerRecord, sendAnswer);
    if (previous.blocked) return previous.delivery;
    const token = this.ports.token(binding.botId);
    if (!token) {
      this.ports.evaluationService.recordCardDelivery(
        answer.carrierId,
        {
          status: "unavailable",
          deliveryId: "",
          messageId: null,
          expiresAt: this.now(),
          updatedAt: this.now(),
          errorCode: null,
        },
        answer.answerText,
      );
      if (sendAnswer) throw new Error("Lark answer bot unavailable");
      return null;
    }
    const key = entryKey(binding, token, answer.carrierId);
    if (this.entries.has(key)) return null;
    if (this.nonces.size + 1 > 512) throw new Error("Lark answer evaluation capacity reached");
    const entry = this.createEntry(binding, answer, answerRecord, token, key, sendAnswer);
    this.entries.set(key, entry);
    this.nonces.set(entry.nonce, entry);
    return this.sendEntry(entry, guard, sendAnswer);
  }

  /** 主动定时结果卡片：归属 scheduleId/runId，不伪造收到的用户消息。 */
  async publishScheduled(
    target: LarkScheduledAnswerCardTarget,
    sendCard: LarkAnswerCardSender,
  ): Promise<{ messageId: string }> {
    this.prune();
    const actions = parseLarkAnswerCardActions(target.actions).filter(
      (action) => action.type !== "voice",
    );
    if (actions.length === 0) throw new Error("Scheduled answer card has no applicable actions");
    const binding: LarkAnswerCardBinding = {
      botId: target.botId,
      appId: target.appId,
      chatId: target.chatId,
      userOpenId: "",
      agentId: target.agentId ?? "",
      config: target.config,
      schedule: {
        scheduleId: target.scheduleId,
        runId: target.runId,
        agentId: target.agentId,
      },
    };
    if (!this.ports.isAuthorized(binding, "", null))
      throw new Error("Lark schedule notification unavailable");
    const token = this.ports.token(target.botId);
    if (!token) throw new Error("Lark answer bot unavailable");
    const carrierId = `schedule:${target.scheduleId}:${target.runId}`;
    const deliveryId = carrierId;
    const answerRecord = this.ports.evaluationService.registerAnswer({
      agentId: target.agentId ?? "",
      sessionId: `schedule:${target.scheduleId}`,
      invocationId: `schedule:${target.scheduleId}:${target.runId}`,
      turnId: "notification",
      source: {
        botId: target.botId,
        appId: target.appId,
        chatId: target.chatId,
        messageId: "",
      },
      delivery: { messageId: "", cardId: null, threadId: null },
      carrierId,
      schedule: {
        scheduleId: target.scheduleId,
        runId: target.runId,
        agentId: target.agentId,
      },
      policySnapshot: { answerCardActions: actions },
    });
    const previous = answerRecord.policySnapshot.larkEvaluationCard as
      | { status?: string; messageId?: string | null }
      | undefined;
    if (previous?.status === "sent" && previous.messageId) return { messageId: previous.messageId };
    // 发送结果未知时绝不自动重发，保持与普通回答卡片及结果通知一致的幂等边界。
    if (previous?.status === "unknown" || previous?.status === "sending")
      throw new Error("Lark answer delivery result is unknown");
    const key = entryKey(binding, token, carrierId);
    const existing = this.entries.get(key);
    if (existing) {
      if (!existing.messageId) throw new Error("Lark answer delivery result is unknown");
      return { messageId: existing.messageId };
    }
    if (this.nonces.size + 1 > 512) throw new Error("Lark answer evaluation capacity reached");
    const answer: LarkAnswerEvaluationTarget = {
      agentId: target.agentId ?? "",
      invocationId: `schedule:${target.scheduleId}:${target.runId}`,
      turnId: "notification",
      delivery: { messageId: "", cardId: null, threadId: null },
      carrierId,
      answerText: target.text,
      cardEnabled: true,
      deliveryId,
    };
    const entry = this.createEntry(binding, answer, answerRecord, token, key);
    entry.actionId = "";
    entry.answerId = "";
    entry.evaluationPrompt = "这个结果对你有帮助吗？卡片发送后 10 分钟内有效。";
    this.entries.set(key, entry);
    this.nonces.set(entry.nonce, entry);
    const delivery = await this.sendEntry(entry, undefined, sendCard);
    if (!delivery.messageId) throw new Error("Answer evaluation message unavailable");
    return { messageId: delivery.messageId };
  }

  private registerAnswer(
    binding: LarkAnswerCardBinding,
    answer: LarkAnswerEvaluationTarget,
    sendAnswer?: LarkAnswerCardSender,
  ) {
    const actionId = `voice:${answer.agentId}:${answer.invocationId}:${answer.turnId}`;
    const voiceBinding = this.ports.getVoiceBinding?.(actionId);
    // 先注册中立评价载体，再发送卡片；重复发布会命中同一 carrier，保持幂等。
    return this.ports.evaluationService.registerAnswer({
      agentId: answer.agentId,
      sessionId: `lark:${binding.sourceChatId ?? binding.chatId}`,
      invocationId: answer.invocationId,
      turnId: answer.turnId,
      source: {
        botId: binding.botId,
        appId: binding.appId,
        chatId: binding.sourceChatId ?? binding.chatId,
        messageId: binding.sourceMessageId ?? binding.replyMessageId ?? "",
      },
      delivery: sendAnswer
        ? (this.ports.evaluationService.get(answer.carrierId)?.delivery ?? answer.delivery)
        : answer.delivery,
      carrierId: answer.carrierId,
      policySnapshot: {
        answerCardActions:
          answer.cardEnabled === false
            ? []
            : resolveLarkAnswerCardActions(binding.config?.answerCardActions),
        larkVoiceExpiresAt: voiceBinding ? voiceBinding.expiresAt : this.now() + 10 * 60_000,
      },
    });
  }

  private previousDelivery(
    binding: LarkAnswerCardBinding,
    answerRecord: LarkAnswerEvaluationRecord,
    sendAnswer?: LarkAnswerCardSender,
  ): { blocked: boolean; delivery: LarkAnswerDelivery | null } {
    const previous = answerRecord.policySnapshot.larkEvaluationCard as
      | { status?: string; messageId?: string | null; deliveryId?: string; updatedAt?: number }
      | undefined;
    // A lost response may still have created a remote message. Never resend it automatically.
    if (previous?.status === "unknown" || previous?.status === "sending") {
      if (sendAnswer) {
        // 本地取消/进程中断留下的在途或未知标记会永久挡住这张回答卡片。
        // 超过阈值后允许再发一次：宁可极端情况下重复一张卡片，也不能让回答永远不到。
        if (this.now() - (previous.updatedAt ?? 0) >= UNKNOWN_RETRY_MS) {
          this.ports.evaluationService.recordCardDelivery(
            answerRecord.carrierId,
            {
              status: "failed",
              deliveryId: previous.deliveryId ?? "",
              messageId: null,
              expiresAt: this.now() + UNKNOWN_RETRY_MS,
              updatedAt: this.now(),
              errorCode: null,
            },
            "",
          );
          return { blocked: false, delivery: null };
        }
        throw new Error("Lark answer delivery result is unknown");
      }
      return { blocked: true, delivery: null };
    }
    if (sendAnswer && previous?.status === "sent" && previous.messageId) {
      if (!this.ports.isAuthorized(binding, previous.deliveryId ?? "", previous.messageId))
        throw new Error("Lark answer delivery revoked");
      return {
        blocked: true,
        delivery: { ...answerRecord.delivery, messageId: previous.messageId },
      };
    }
    return { blocked: false, delivery: null };
  }

  private createEntry(
    binding: LarkAnswerCardBinding,
    answer: LarkAnswerEvaluationTarget,
    answerRecord: LarkAnswerEvaluationRecord,
    token: string,
    key: string,
    sendAnswer?: LarkAnswerCardSender,
  ): Entry {
    // 语音总结与自动触发的 actionId 保持一致，命中同一 job 不会重发。
    const answerId = answer.invocationId;
    return {
      key,
      actions:
        answerRecord.policySnapshot.answerCardActions === undefined
          ? resolveLarkAnswerCardActions(binding.config?.answerCardActions)
          : parseLarkAnswerCardActions(answerRecord.policySnapshot.answerCardActions),
      binding,
      token,
      deliveryId: answer.deliveryId ?? `answer:${randomUUID()}`,
      expiresAt: this.now() + 10 * 60_000,
      // A renewed evaluation card cannot renew a previously expired voice action.
      voiceExpiresAt:
        typeof answerRecord.policySnapshot.larkVoiceExpiresAt === "number" &&
        Number.isFinite(answerRecord.policySnapshot.larkVoiceExpiresAt)
          ? answerRecord.policySnapshot.larkVoiceExpiresAt
          : undefined,
      messageId: null,
      nonce: sendAnswer ? createHmac("sha256", token).update(key).digest("hex") : randomUUID(),
      carrierId: answer.carrierId,
      consumed: false,
      answerText: answer.answerText,
      cardText: answer.cardText ?? answer.answerText,
      threadId: null,
      actionId: `voice:${answer.agentId}:${answer.invocationId}:${answer.turnId}`,
      answerId,
    };
  }

  private async sendEntry(
    entry: Entry,
    guard?: LarkDeliveryGuard,
    sendAnswer?: LarkAnswerCardSender,
  ): Promise<LarkAnswerDelivery> {
    const recordDelivery = (
      status: "sending" | "sent" | "failed" | "unknown" | "unavailable",
      errorCode: number | null = null,
    ) =>
      this.ports.evaluationService.recordCardDelivery(
        entry.carrierId,
        {
          status,
          deliveryId: entry.deliveryId,
          messageId: entry.messageId,
          expiresAt: entry.expiresAt,
          updatedAt: this.now(),
          errorCode,
        },
        entry.answerText.replace(/\s+/gu, " ").trim(),
        sendAnswer && status === "sent" && entry.messageId
          ? { messageId: entry.messageId, cardId: null, threadId: entry.threadId }
          : undefined,
      );
    let attempted = false;
    try {
      recordDelivery("sending");
      attempted = true;
      const sent = sendAnswer
        ? await sendAnswer(answerCard(entry))
        : await this.ports.send(entry.binding, answerCard(entry), entry.deliveryId, guard);
      if (!sent.messageId) throw new Error("Answer evaluation message unavailable");
      entry.messageId = sent.messageId;
      entry.threadId =
        "threadId" in sent && typeof sent.threadId === "string" ? sent.threadId : null;
      // 消息已经在飞书侧发出，即使随后的守卫判定失效也要落成 sent，
      // 否则回执停留在 pending，撤回与重试都无从判断。
      recordDelivery("sent");
      guard?.assertActive();
      if (!this.assert(entry)) throw new Error("Answer evaluation conversation expired");
      return { messageId: entry.messageId, cardId: null, threadId: entry.threadId };
    } catch (error) {
      this.drop(entry);
      // entry.messageId 存在说明消息已经发出并记为 sent，不能用失败状态覆盖它。
      if (attempted && !entry.messageId) {
        const described = describeLarkApiError(error);
        const rejected =
          described.code !== null &&
          DEFINITIVE_SEND_REJECTIONS.has(described.code) &&
          !described.transportCode &&
          (described.httpStatus === null || described.httpStatus < 500) &&
          described.httpStatus !== 408;
        // 本地取消没有触达飞书，记成 failed 才能重试；误记为 unknown 会永久锁死这张回答卡片。
        const cancelled = isPreSendCancellation(error);
        let status: "unavailable" | "failed" | "unknown" =
          rejected || cancelled ? "failed" : "unknown";
        if (entry.messageId) status = "unavailable";
        recordDelivery(status, described.code);
      }
      throw error;
    }
  }

  async handleAction(botId: string, event: LarkCardAction): Promise<LarkCardActionResult> {
    this.prune();
    const nonce = typeof event.value.nonce === "string" ? event.value.nonce : "";
    const entry = this.nonces.get(nonce);
    if (!entry || event.value.kind !== "paseo_answer") return result("error", "评价已过期或不可用");
    if (!this.cardTargetMatches(entry, botId, event)) return result("error", "评价不属于当前会话");
    if (
      entry.carrierId !== (typeof event.value.carrierId === "string" ? event.value.carrierId : "")
    )
      return result("error", "评价不属于当前回答");
    const rating = event.value.rating;
    if (!isRating(rating)) return result("error", "无效的评价类型");
    if (!entry.actions.some((action) => action.type === "rating" && action.rating === rating))
      return result("error", "当前回答未提供此评价按钮");
    try {
      if (!this.assert(entry)) return result("error", "评价会话已过期");
      // 操作者身份只信任官方回调携带的身份，绝不从按钮 value 自报。
      const operatorId = event.userUnionId ?? event.userOpenId;
      if (!operatorId) return result("error", "无法确认操作者身份");
      if (entry.consumed) return result("error", "已提交过评价");
      if (rating === "negative" && event.value.operation !== "submit") {
        return {
          ...result("info", "可补充原因后提交差评"),
          card: { type: "raw", data: answerCard(entry, "form") },
        };
      }
      const reason = optionalText(event.formValue.reason) ?? optionalText(event.value.reason);
      const comment = optionalText(event.formValue.comment) ?? optionalText(event.value.comment);
      this.ports.evaluationService.evaluate(entry.carrierId, {
        operatorId,
        rating,
        reason,
        comment,
      });
      entry.consumed = true;
      return {
        ...result("success", "感谢你的反馈"),
        card: { type: "raw", data: answerCard(entry, rating) },
      };
    } catch {
      return result("error", "评价提交失败，请稍后重试");
    }
  }

  async handleVoiceAction(botId: string, event: LarkCardAction): Promise<LarkCardActionResult> {
    this.prune();
    const nonce = typeof event.value.nonce === "string" ? event.value.nonce : "";
    const entry = this.nonces.get(nonce);
    if (!entry || event.value.kind !== "paseo_voice")
      return result("error", "语音总结已过期或不可用");
    if (entry.binding.schedule) return result("error", "定时任务结果卡片不支持语音操作");
    if (!this.cardTargetMatches(entry, botId, event))
      return result("error", "语音总结不属于当前会话");
    if (
      entry.carrierId !== (typeof event.value.carrierId === "string" ? event.value.carrierId : "")
    )
      return result("error", "语音总结不属于当前回答");
    try {
      if (
        !this.assert(entry) ||
        entry.voiceExpiresAt === undefined ||
        this.now() >= entry.voiceExpiresAt
      )
        return result("error", "语音总结会话已过期");
      if (!this.voiceAnswerMatches(entry)) return result("error", "语音总结原回答已不可用");
      // 操作者身份只信任官方回调携带的身份，绝不从按钮 value 自报。
      const operatorId = event.userUnionId ?? event.userOpenId;
      if (!operatorId) return result("error", "无法确认操作者身份");
      const response = await this.executeVoiceOperation(entry, event, operatorId);
      entry.voiceStatus = response.toast.content;
      return {
        ...response,
        card: { type: "raw", data: answerCard(entry, entry.cardState ?? "initial") },
      };
    } catch {
      return result("error", "语音总结生成失败，请稍后重试");
    }
  }

  private async executeVoiceOperation(
    entry: Entry,
    event: LarkCardAction,
    operatorId: string,
  ): Promise<LarkCardActionResult> {
    const operation = event.value.operation ?? "generate";
    if (!["generate", "query", "cancel"].includes(String(operation)))
      return result("error", "无效的语音操作");
    const existing = this.ports.getVoiceJob?.(entry.actionId) ?? null;
    // The initial principal may be an openId and the callback may also have a unionId.
    if (existing && !this.voiceOperatorMatches(existing, entry, event))
      return result("error", "语音任务不属于当前操作者或回答");
    if (operation === "query") return voiceSummaryCardResult(existing);
    if (operation === "cancel")
      return voiceSummaryCardResult(
        existing ? (this.ports.cancelVoice?.(entry.actionId) ?? null) : null,
      );
    const job = await this.ports.publishVoice(
      entry.binding,
      entry.answerText,
      entry.actionId,
      entry.answerId,
      {
        principal: operatorId,
        unionId: event.userUnionId ?? null,
        openId: event.userOpenId ?? null,
      },
      entry.voiceExpiresAt,
    );
    return voiceSummaryCardResult(job);
  }

  private cardTargetMatches(entry: Entry, botId: string, event: LarkCardAction): boolean {
    const binding = entry.binding;
    return (
      botId === binding.botId &&
      event.appId === binding.appId &&
      event.chatId === binding.chatId &&
      (Boolean(binding.schedule) || event.userOpenId === binding.userOpenId) &&
      Boolean(entry.messageId) &&
      event.messageId === entry.messageId
    );
  }

  private voiceAnswerMatches(entry: Entry): boolean {
    const answer = this.ports.evaluationService.get(entry.carrierId);
    const binding = entry.binding;
    return Boolean(
      answer &&
      answer.agentId === binding.agentId &&
      answer.invocationId === entry.answerId &&
      `voice:${answer.agentId}:${answer.invocationId}:${answer.turnId}` === entry.actionId &&
      answer.source.botId === binding.botId &&
      answer.source.appId === binding.appId &&
      answer.source.chatId === (binding.sourceChatId ?? binding.chatId) &&
      answer.source.messageId === (binding.sourceMessageId ?? binding.replyMessageId) &&
      answer.policySnapshot.larkVoiceExpiresAt === entry.voiceExpiresAt &&
      this.ports.isAuthorized(
        {
          ...binding,
          sourceMessageId: answer.delivery.messageId,
          sourceChatId: binding.chatId,
        },
        "",
        null,
      ),
    );
  }

  private voiceOperatorMatches(
    job: LarkVoiceSummaryJob,
    entry: Entry,
    event: LarkCardAction,
  ): boolean {
    return (
      job.binding.operator.openId === event.userOpenId &&
      job.binding.answerId === entry.answerId &&
      job.binding.expiresAt === entry.voiceExpiresAt
    );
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

  /** 只读查询评价账本，供 App 设置界面展示。 */
  listEvaluations(): LarkAnswerEvaluationRecord[] {
    this.prune();
    const active = new Set([...this.entries.values()].map((entry) => entry.carrierId));
    const records = this.ports.evaluationService.list();
    for (const record of records) {
      const value = record.policySnapshot.larkEvaluationCard;
      if (
        !value ||
        typeof value !== "object" ||
        Array.isArray(value) ||
        active.has(record.carrierId)
      )
        continue;
      const card = value as Record<string, unknown>;
      // A receipt survives reconnects; the short-lived callback authorization does not.
      let status = card.status;
      if (status === "sending") status = "unknown";
      if (
        status === "sent" &&
        !record.rating &&
        typeof card.expiresAt === "number" &&
        this.now() < card.expiresAt
      )
        status = "unavailable";
      record.policySnapshot = { ...record.policySnapshot, larkEvaluationCard: { ...card, status } };
    }
    return records;
  }

  getEvaluation(carrierId: string): LarkAnswerEvaluationRecord | null {
    return this.ports.evaluationService.get(carrierId);
  }
}
