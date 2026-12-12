import path from "node:path";
import type { LarkReplyMode } from "@getpaseo/protocol/channel/lark/reply-mode";
import { effectiveLarkReplyMode } from "./lark-reply-mode.js";
import { createHash } from "node:crypto";
import type { Logger } from "pino";
import type { AgentManager, AgentManagerEvent } from "../../agent/agent-manager.js";
import { getAgentStreamEventTurnId } from "../../agent/agent-sdk-types.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import {
  LarkConversationTransport,
  larkAgentEventLogContext,
} from "./lark-conversation-transport.js";
import { safeLarkTransportError } from "./lark-sdk-logger.js";
import type { LarkCardStream } from "./lark-card-stream.js";
import type { LarkDeliveryTarget, LarkMessageDeletedEvent } from "./lark-transport-types.js";
import { splitLarkText } from "./lark-message-format.js";
import type { TextToSpeechProvider } from "../../speech/speech-provider.js";
import type { LarkAnswerEvaluationRecord } from "./lark-answer-evaluation-service.js";
import type { LarkHandoffRecord } from "./lark-human-handoff-service.js";
import type { LarkVoicePreparation } from "./lark-voice-summary-service.js";

interface InvocationReply {
  context: LarkInvocationContext;
  replyMessageId?: string;
  replyMode: LarkReplyMode;
  formatDraft?: (text: string) => string;
  owner: "sender" | "oauth";
  turnId?: string;
  previousTurnId?: string;
  draft: string;
  stream?: Promise<LarkCardStream>;
  finishing: boolean;
  canceled: boolean;
  streamingDisabled: boolean;
  deliveryDeferred: boolean;
  deliveryChatId?: string;
  replyInThread?: boolean;
  stagedEvents?: AgentManagerEvent[];
}

function safeStreamingDraft(draft: string): string {
  const marker = draft.lastIndexOf("<");
  return marker >= 0 && !draft.slice(marker).includes(">") ? draft.slice(0, marker) : draft;
}

export interface LarkTransportRegistration {
  readonly previousTurnCompleted: boolean;
  commit(options: { acceptSameTurn: boolean }): Promise<void>;
  rollback(): Promise<void>;
}

interface AdmissionReplay {
  accepted: boolean;
  sameTurn: boolean;
  previousTurnId?: string;
  relevantTurnId?: string;
  seenRelevantTurn: boolean;
  canceledPrevious: boolean;
}

function resolveReplyInThread(mode: LarkReplyMode, explicit?: boolean): boolean | undefined {
  return explicit ?? (mode === "quote" ? false : undefined);
}

export interface LarkChannelTransportOptions {
  paseoHome: string;
  adapter: LarkChannelClientAdapter;
  agentManager: AgentManager;
  logger: Logger;
  currentContext(agentId: string): LarkInvocationContext | null;
  config(botId: string): StoredLarkChannelConfig | null;
  authorizedOpenId(context: LarkInvocationContext, owner: "sender" | "oauth"): string | null;
  onCancelled(agentId: string): void | Promise<void>;
  canDeliver?(context: LarkInvocationContext): boolean;
  prepareDelivery?(context: LarkInvocationContext, body: string): Promise<boolean>;
  deliveryFailed?(context: LarkInvocationContext): Promise<void>;
  onStreamDelivered?(
    context: LarkInvocationContext,
    receipt: { messageId: string; threadId: string | null },
  ): Promise<void>;
  /** 评价 store 文件路径；仅在显式提供时启用最终回答评价卡片。 */
  answersPath?: string;
  /** 派单账本文件路径；与 dispatchSecretPath 同时提供时启用派单任务卡。 */
  dispatchesPath?: string;
  /** 派单 capability 签名密钥文件路径；与 dispatchesPath 同时提供时启用派单任务卡。 */
  dispatchSecretPath?: string;
  /** 语音总结 store 文件路径；仅在显式提供时启用渠道语音总结。 */
  voiceSummariesPath?: string;
  /** 解析 TTS provider；返回 null 时语音总结落 unavailable。 */
  resolveTts?: () => TextToSpeechProvider | null;
  resolveVoicePreparation?: (agentId: string) => LarkVoicePreparation;
}

/** Channel lifecycle bridge. Invocation identity survives removal of a pending relay. */
export class LarkChannelTransport {
  static async open(options: LarkChannelTransportOptions): Promise<LarkChannelTransport> {
    const service = new LarkChannelTransport(options);
    await service.initialize();
    return service;
  }
  async initialize(): Promise<void> {
    await this.conversation.initialize();
  }

  readonly conversation: LarkConversationTransport;
  private readonly invocations = new Map<string, InvocationReply>();
  private closed = false;

  constructor(private readonly options: LarkChannelTransportOptions) {
    this.conversation = new LarkConversationTransport({
      ...options,
      receiptsPath: path.join(options.paseoHome, "channels", "lark-delivery-receipts.json"),
      answersPath: options.answersPath,
      dispatchesPath: options.dispatchesPath,
      dispatchSecretPath: options.dispatchSecretPath,
      voiceSummariesPath: options.voiceSummariesPath,
      resolveTts: options.resolveTts,
      subscribeAgentEvents: false,
      permissionRunOptions: (binding) => {
        const context = this.invocations.get(binding.agentId)?.context;
        return context
          ? {
              invocationAttribution: {
                source: "lark",
                invocationId: context.invocationId,
                botId: context.receivingBotId,
                userId: context.userId,
                chatId: context.chatId,
                threadId: context.threadId,
                messageId: context.messageId,
              },
            }
          : undefined;
      },
      resolveBindings: (agentId) => {
        const reply = this.invocations.get(agentId);
        if (!reply || reply.finishing || reply.deliveryDeferred || !this.isLive(reply)) return [];
        const config = options.config(reply.context.receivingBotId);
        const userOpenId = options.authorizedOpenId(reply.context, reply.owner);
        return config &&
          userOpenId &&
          config.enabled &&
          config.appId === reply.context.receivingAppId
          ? [
              {
                config,
                userOpenId,
                botId: reply.context.receivingBotId,
                appId: reply.context.receivingAppId,
                chatId: reply.context.chatId,
                agentId,
                replyMessageId: reply.replyMessageId,
                sourceMessageId: reply.context.messageId,
              },
            ]
          : [];
      },
    });
  }

  register(
    context: LarkInvocationContext,
    replyMessageId: string,
    owner: InvocationReply["owner"],
    formatDraft?: InvocationReply["formatDraft"],
    deliveryDeferred = false,
    replyMode?: LarkReplyMode,
    replyInThread?: boolean,
  ): boolean {
    const registration = this.stage(
      context,
      replyMessageId,
      owner,
      formatDraft,
      undefined,
      false,
      deliveryDeferred,
      replyMode,
      replyInThread,
    );
    if (!registration) return false;
    void registration.commit({ acceptSameTurn: false });
    return true;
  }

  stage(
    context: LarkInvocationContext,
    replyMessageId: string,
    owner: InvocationReply["owner"],
    formatDraft?: InvocationReply["formatDraft"],
    replayEvent: (event: AgentManagerEvent) => Promise<void> = async (event) =>
      this.handleAgentEvent(event),
    detachReplay = false,
    deliveryDeferred = false,
    replyMode?: LarkReplyMode,
    replyInThread?: boolean,
  ): LarkTransportRegistration | null {
    if (!context.agentId || this.closed) return null;
    for (const [agentId, entry] of this.invocations) {
      if (entry.context.expiresAt <= Date.now()) {
        this.invocations.delete(agentId);
        if (entry.stream) void entry.stream.then(async (stream) => stream.halt()).catch(() => {});
      }
    }
    const mode = effectiveLarkReplyMode(
      replyMode ?? this.options.config(context.receivingBotId)?.replyMode,
      context,
    );
    const reply: InvocationReply = {
      context,
      replyMode: mode,
      replyMessageId: mode !== "direct" ? replyMessageId : undefined,
      owner,
      formatDraft,
      draft: "",
      finishing: false,
      canceled: false,
      streamingDisabled: false,
      deliveryDeferred,
      replyInThread: resolveReplyInThread(mode, replyInThread),
      stagedEvents: [],
      // Registration precedes the new prompt, so the foreground turn still belongs to its predecessor.
      previousTurnId:
        this.invocations.get(context.agentId)?.turnId ??
        this.options.agentManager.getAgent(context.agentId)?.activeForegroundTurnId ??
        undefined,
    };
    if (!this.isLive(reply)) return null;
    const previous = this.invocations.get(context.agentId);
    if (!previous && this.invocations.size >= 512)
      throw new Error("Lark active invocation limit reached");
    this.invocations.set(context.agentId, reply);
    const agentId = context.agentId;
    const previousTurnCompleted = () => {
      const turnId = reply.previousTurnId ?? previous?.turnId;
      return (
        !!turnId &&
        !!reply.stagedEvents?.some(
          (event) =>
            event.type === "agent_stream" &&
            event.event.type === "turn_completed" &&
            getAgentStreamEventTurnId(event.event) === turnId,
        )
      );
    };
    const replay = async (accepted: boolean, sameTurn = false) => {
      const events = reply.stagedEvents ?? [];
      // The manager emits idle before the terminal stream event. A genuine completion
      // in this batch makes that idle eligible without admitting cancellation/failure.
      const completedPrevious = previousTurnCompleted();
      const canceledPrevious =
        !accepted &&
        !completedPrevious &&
        events.some(
          (event) =>
            event.type === "agent_stream" &&
            event.event.type === "turn_canceled" &&
            getAgentStreamEventTurnId(event.event) === (reply.previousTurnId ?? previous?.turnId),
        );
      reply.stagedEvents = undefined;
      const selection: AdmissionReplay = {
        accepted,
        sameTurn,
        previousTurnId: reply.previousTurnId,
        relevantTurnId:
          accepted && !sameTurn ? undefined : (reply.previousTurnId ?? previous?.turnId),
        seenRelevantTurn: sameTurn || (!accepted && completedPrevious),
        canceledPrevious,
      };
      for (const event of events) {
        if (event.type === "agent_stream") {
          if (!this.isRelevantAdmissionStream(event, selection)) continue;
        } else if (event.type === "agent_state") {
          if (selection.canceledPrevious) {
            // Retain permission routing, but no activity state from a canceled
            // predecessor may restore relay liveness or trigger terminal bookkeeping.
            await this.handleAgentEvent(event);
            continue;
          }
          if (!this.isRelevantAdmissionState(event, selection)) continue;
        }
        await replayEvent(event);
      }
    };
    const deliverReplay = async (accepted: boolean, sameTurn = false) => {
      const delivery = replay(accepted, sameTurn);
      if (!detachReplay) return delivery;
      void delivery.catch((err) =>
        this.options.logger.warn({ err, agentId }, "Lark admission event replay failed"),
      );
    };
    return {
      get previousTurnCompleted() {
        return previousTurnCompleted();
      },
      commit: async ({ acceptSameTurn }) => {
        if (this.invocations.get(agentId) !== reply) return;
        if (acceptSameTurn) {
          reply.turnId = reply.previousTurnId;
          reply.previousTurnId = undefined;
        }
        if (previous?.stream)
          void previous.stream.then(async (stream) => stream.halt()).catch(() => {});
        await deliverReplay(true, acceptSameTurn);
      },
      rollback: async () => {
        if (this.invocations.get(agentId) !== reply) return;
        if (previous) this.invocations.set(agentId, previous);
        else this.invocations.delete(agentId);
        await deliverReplay(false);
      },
    };
  }

  private isRelevantAdmissionStream(
    event: Extract<AgentManagerEvent, { type: "agent_stream" }>,
    replay: AdmissionReplay,
  ): boolean {
    if (!replay.accepted && event.event.type === "turn_canceled") return false;
    const turnId = getAgentStreamEventTurnId(event.event);
    if (
      replay.accepted &&
      !replay.sameTurn &&
      event.event.type === "turn_started" &&
      turnId !== replay.previousTurnId
    )
      replay.relevantTurnId = turnId;
    if (turnId && turnId !== replay.relevantTurnId) return false;
    if (
      !turnId &&
      !replay.accepted &&
      !["permission_requested", "permission_resolved"].includes(event.event.type)
    )
      return false;
    if (turnId && turnId === replay.relevantTurnId) replay.seenRelevantTurn = true;
    return true;
  }

  private isRelevantAdmissionState(
    event: Extract<AgentManagerEvent, { type: "agent_state" }>,
    replay: AdmissionReplay,
  ): boolean {
    const turnId = event.agent.activeForegroundTurnId ?? event.agent.activeTurnId;
    if (turnId && turnId !== replay.relevantTurnId) return false;
    // Startup failure states have no accepted turn. They must not finalize either binding.
    if (
      !turnId &&
      !replay.seenRelevantTurn &&
      !event.agent.pendingPermissions.size &&
      !this.options.agentManager.getPendingPermissions(event.agent.id).length
    )
      return false;
    return replay.accepted || !["error", "closed"].includes(event.agent.lifecycle);
  }

  private target(reply: InvocationReply, part = "card"): LarkDeliveryTarget {
    const context = reply.context;
    return {
      botId: context.receivingBotId,
      appId: context.receivingAppId,
      chatId: reply.deliveryChatId ?? context.chatId,
      sourceMessageId: context.messageId,
      sourceChatId: context.chatId,
      deliveryId: `${context.agentId}:${context.invocationId}:${part}`,
      ...(reply.replyInThread === undefined ? {} : { replyInThread: reply.replyInThread }),
    };
  }

  private isLive(reply: InvocationReply): boolean {
    return (
      !this.closed &&
      !reply.canceled &&
      reply.context.expiresAt > Date.now() &&
      (this.options.canDeliver?.(reply.context) ?? true) &&
      !this.conversation?.isSourceRevoked(this.target(reply))
    );
  }

  sourceRevoked(
    context: Pick<
      LarkInvocationContext,
      "receivingBotId" | "receivingAppId" | "chatId" | "messageId"
    >,
  ): boolean {
    return (
      this.closed ||
      this.conversation.isSourceRevoked({
        botId: context.receivingBotId,
        appId: context.receivingAppId,
        chatId: context.chatId,
        sourceMessageId: context.messageId,
        deliveryId: "",
      })
    );
  }

  async handleAgentEvent(event: AgentManagerEvent): Promise<void> {
    if (this.closed || this.bufferStagedEvent(event)) return;
    if (!(await this.prepareAgentEventDelivery(event))) return;
    try {
      await this.conversation.handleAgentEvent(event);
    } catch (error) {
      const binding = this.agentEventBinding(event);
      if (binding) await this.options.deliveryFailed?.(binding.context);
      this.options.logger.warn(
        {
          ...larkAgentEventLogContext(event),
          err: safeLarkTransportError(error),
        },
        "Lark permission card delivery failed",
      );
    }
    if (event.type !== "agent_stream") return;
    await this.handleAgentStream(event);
  }

  private async handleAgentStream(
    event: Extract<AgentManagerEvent, { type: "agent_stream" }>,
  ): Promise<void> {
    const reply = this.invocations.get(event.agentId);
    if (!reply || !this.isLive(reply)) return;
    const turnId = getAgentStreamEventTurnId(event.event);
    if (event.event.type === "turn_started") {
      if (this.options.currentContext(event.agentId)?.invocationId !== reply.context.invocationId)
        return;
      reply.turnId = turnId;
    }
    if (turnId && (reply.turnId ? turnId !== reply.turnId : turnId === reply.previousTurnId))
      return;
    if (event.event.type === "turn_canceled") {
      reply.canceled = true;
      try {
        await this.notifyCancelled(event.agentId);
      } finally {
        await this.discard(event.agentId, true);
      }
      return;
    }
    if (reply.finishing) return;
    if (
      event.event.type !== "timeline" ||
      event.event.item.type !== "assistant_message" ||
      !reply.formatDraft ||
      reply.deliveryDeferred ||
      reply.streamingDisabled
    )
      return;
    await this.updateDraft(reply, event.event.item.text);
  }

  private agentEventBinding(event: AgentManagerEvent): InvocationReply | undefined {
    if (event.type === "agent_state") return this.invocations.get(event.agent.id);
    if ("agentId" in event) return this.invocations.get(event.agentId);
    return undefined;
  }

  private async prepareAgentEventDelivery(event: AgentManagerEvent): Promise<boolean> {
    const binding = this.agentEventBinding(event);
    if (!binding || binding.deliveryDeferred || !this.isLive(binding)) return true;
    return await this.prepareDelivery(binding, "");
  }

  bufferStagedEvent(event: AgentManagerEvent): boolean {
    if (event.type !== "agent_stream" && event.type !== "agent_state") return false;
    const agentId = event.type === "agent_stream" ? event.agentId : event.agent.id;
    const staged = this.invocations.get(agentId)?.stagedEvents;
    if (!staged) return false;
    staged.push(
      event.type === "agent_state"
        ? {
            ...event,
            agent: { ...event.agent, pendingPermissions: new Map(event.agent.pendingPermissions) },
          }
        : event,
    );
    return true;
  }

  private async updateDraft(reply: InvocationReply, delta: string): Promise<void> {
    if (!reply.formatDraft) return;
    const config = this.options.config(reply.context.receivingBotId);
    const api = this.options.adapter;
    if (
      !config?.enabled ||
      config.appId !== reply.context.receivingAppId ||
      !api.sendMessage ||
      !api.patchCard
    )
      return;
    // Only one bounded full snapshot is retained. Never publish incomplete routing markers.
    reply.draft += delta;
    if (Buffer.byteLength(reply.draft) > 28_000) {
      reply.streamingDisabled = true;
      reply.draft = "";
      return;
    }
    const safeDraft = safeStreamingDraft(reply.draft);
    if (!safeDraft.trim() || safeDraft.includes("<paseo-no-substitute-answer")) return;
    const text = reply.formatDraft(safeDraft);
    if (!text.trim()) return;
    if (!(await this.prepareDelivery(reply, text))) return;
    try {
      reply.stream ??= this.conversation.startStream(
        this.target(reply),
        config,
        reply.replyMessageId,
      );
      const stream = await reply.stream;
      if (this.isLive(reply))
        await this.options.onStreamDelivered?.(reply.context, {
          messageId: stream.messageId,
          threadId: stream.threadId,
        });
      if (this.isLive(reply) && !reply.finishing) await stream.setText(text);
    } catch {
      await this.options.deliveryFailed?.(reply.context);
      // An ambiguous send outcome must keep its UUID and card reference for final retry.
      this.options.logger.warn(
        { agentId: reply.context.agentId },
        "Lark stream requires final delivery recovery",
      );
    }
  }

  async complete(
    agentId: string,
    text: string,
    sourceMessageId?: string,
    destination?: { chatId: string; replyMessageId: string },
    answerEvaluationEnabled = true,
    voiceMessageEnabled?: boolean,
  ): Promise<{ messageId: string | null; threadId: string | null } | null | undefined> {
    const reply = this.invocations.get(agentId);
    if (reply?.stagedEvents) return null;
    if (reply && sourceMessageId && reply.context.messageId !== sourceMessageId) return null;
    if (!reply) {
      // Durable delivery requires its original binding; legacy fallback would bypass recall.
      if (this.closed || this.options.adapter.sendMessage) return null;
      const context = this.options.currentContext(agentId);
      return context && this.sourceRevoked(context) ? null : undefined;
    }
    reply.finishing = true;
    reply.deliveryDeferred = false;
    if (destination) {
      reply.deliveryChatId = destination.chatId;
      reply.replyMessageId = reply.replyMode !== "direct" ? destination.replyMessageId : undefined;
    }
    const config = this.options.config(reply.context.receivingBotId);
    if (!this.isLive(reply) || !config?.enabled || config.appId !== reply.context.receivingAppId)
      return null;
    if (!this.options.adapter.sendMessage) return undefined;
    try {
      return await this.deliverFinal(
        reply,
        text,
        config,
        answerEvaluationEnabled,
        voiceMessageEnabled === true,
      );
    } catch {
      this.options.logger.warn(
        { agentId },
        "Lark final delivery failed; receipt retained for retry",
      );
      return null;
    }
  }

  private async prepareDelivery(reply: InvocationReply, body: string): Promise<boolean> {
    if (!this.isLive(reply)) return false;
    return (await this.options.prepareDelivery?.(reply.context, body)) ?? true;
  }

  private async deliverFinal(
    reply: InvocationReply,
    text: string,
    config: StoredLarkChannelConfig,
    answerEvaluationEnabled: boolean,
    voiceMessageEnabled: boolean,
  ): Promise<{ messageId: string | null; threadId: string | null } | null> {
    if (reply.stream && Buffer.byteLength(text) <= 28_000) {
      let stream: LarkCardStream;
      try {
        stream = await reply.stream;
      } catch {
        stream = await this.conversation.startStream(
          this.target(reply),
          config,
          reply.replyMessageId,
        );
      }
      if (!this.isLive(reply)) return null;
      await stream.finish(text);
      if (!this.isLive(reply)) return null;
      await this.publishAnswerEvaluation(
        reply,
        { messageId: stream.messageId, cardId: stream.cardId, threadId: stream.threadId },
        config,
        text,
        answerEvaluationEnabled,
      );
      if (voiceMessageEnabled) await this.publishVoiceSummary(reply, text, config);
      return { messageId: stream.messageId, threadId: stream.threadId };
    }
    if (reply.stream) await this.revokeReplyStream(reply, config);
    const chunks = splitLarkText(text);
    let first: { messageId: string | null; threadId: string | null } | undefined;
    let last: { messageId: string | null; threadId: string | null } | undefined;
    for (const [index, chunk] of chunks.entries()) {
      if (!this.isLive(reply)) return null;
      const receipt = await this.conversation.sendText(
        this.target(reply, `text:${index}`),
        config,
        chunk,
        reply.replyMode !== "direct" ? (first?.messageId ?? reply.replyMessageId) : undefined,
      );
      first ??= receipt;
      last = receipt;
    }
    if (!this.isLive(reply)) return null;
    // 长回答拆分后，仅在末条文本投递成功后发布唯一评价载体与语音总结，前序分片不发布。
    if (last?.messageId) {
      await this.publishAnswerEvaluation(
        reply,
        { messageId: last.messageId, cardId: null, threadId: last.threadId },
        config,
        text,
        answerEvaluationEnabled,
      );
      if (voiceMessageEnabled) await this.publishVoiceSummary(reply, text, config);
    }
    return first ?? null;
  }

  /** 最终回答投递成功后发布评价卡片；发送失败记录安全错误供诊断。 */
  private async publishAnswerEvaluation(
    reply: InvocationReply,
    delivery: { messageId: string; cardId: string | null; threadId: string | null },
    config: StoredLarkChannelConfig,
    text: string,
    answerEvaluationEnabled: boolean,
  ): Promise<void> {
    const context = reply.context;
    if (!context.agentId || !context.invocationId || !reply.turnId) return;
    const userOpenId = this.options.authorizedOpenId(context, reply.owner);
    if (!userOpenId) return;
    const carrierId = `answer:${context.agentId}:${context.invocationId}:${reply.turnId}`;
    try {
      await this.conversation.publishAnswerEvaluation(
        {
          config,
          userOpenId,
          botId: context.receivingBotId,
          appId: context.receivingAppId,
          chatId: reply.deliveryChatId ?? context.chatId,
          sourceChatId: context.chatId,
          agentId: context.agentId,
          replyMessageId: reply.replyMessageId,
          sourceMessageId: context.messageId,
        },
        {
          agentId: context.agentId,
          invocationId: context.invocationId,
          turnId: reply.turnId,
          delivery,
          carrierId,
          answerText: text,
          cardEnabled: answerEvaluationEnabled,
        },
      );
    } catch (error) {
      this.options.logger.warn(
        { agentId: context.agentId, error: safeLarkTransportError(error) },
        "Lark answer evaluation card unavailable",
      );
    }
  }

  /** 最终回答投递成功后发布渠道语音总结；字段缺失或失败一律静默跳过。 */
  private async publishVoiceSummary(
    reply: InvocationReply,
    text: string,
    config: StoredLarkChannelConfig,
  ): Promise<void> {
    const context = reply.context;
    if (!context.agentId || !context.invocationId || !reply.turnId) return;
    const userOpenId = this.options.authorizedOpenId(context, reply.owner);
    if (!userOpenId) return;
    try {
      const evaluation = this.conversation.getAnswerEvaluation(
        `answer:${context.agentId}:${context.invocationId}:${reply.turnId}`,
      );
      const expiresAt = evaluation?.policySnapshot.larkVoiceExpiresAt;
      if (
        !evaluation ||
        evaluation.agentId !== context.agentId ||
        evaluation.invocationId !== context.invocationId ||
        evaluation.turnId !== reply.turnId ||
        evaluation.source.botId !== context.receivingBotId ||
        evaluation.source.appId !== context.receivingAppId ||
        evaluation.source.chatId !== context.chatId ||
        evaluation.source.messageId !== context.messageId ||
        typeof expiresAt !== "number" ||
        !Number.isFinite(expiresAt)
      )
        throw new Error("Lark automatic voice has no trusted first expiry");
      await this.conversation.publishVoiceSummary(
        {
          config,
          userOpenId,
          botId: context.receivingBotId,
          appId: context.receivingAppId,
          chatId: context.chatId,
          agentId: context.agentId,
          replyMessageId: reply.replyMessageId,
          sourceMessageId: context.messageId,
        },
        {
          actionId: `voice:${context.agentId}:${context.invocationId}:${reply.turnId}`,
          answerId: context.invocationId,
          operator: { principal: userOpenId, unionId: null, openId: userOpenId },
          revision: 0,
          summaryText: text,
          expiresAt,
        },
      );
    } catch {
      this.options.logger.warn({ agentId: context.agentId }, "Lark voice summary unavailable");
    }
  }

  private async revokeReplyStream(
    reply: InvocationReply,
    config: StoredLarkChannelConfig,
  ): Promise<void> {
    if (reply.stream) {
      let stream: LarkCardStream | undefined;
      try {
        stream = await reply.stream;
      } catch {
        // Recover the original UUID before replacing an ambiguously sent card.
      }
      if (stream) await stream.revoke();
      else await this.conversation.revokeStream(this.target(reply), config, reply.replyMessageId);
    }
  }

  reviewContext(agentId: string) {
    const reply = this.invocations.get(agentId);
    return reply ? { invocation: structuredClone(reply.context), turnId: reply.turnId } : {};
  }

  async sendReviewedReply(input: {
    invocation: LarkInvocationContext;
    turnId?: string;
    chatId: string;
    replyMessageId: string;
    replyMode: LarkReplyMode;
    text: string;
    answerEvaluationEnabled: boolean;
    voiceMessageEnabled?: boolean;
  }) {
    const reply: InvocationReply = {
      context: input.invocation,
      turnId: input.turnId,
      deliveryChatId: input.chatId,
      replyMessageId: input.replyMode !== "direct" ? input.replyMessageId : undefined,
      replyInThread: resolveReplyInThread(input.replyMode),
      replyMode: input.replyMode,
      owner: "oauth",
      draft: input.text,
      finishing: true,
      canceled: false,
      streamingDisabled: true,
      deliveryDeferred: false,
    };
    const config = this.options.config(input.invocation.receivingBotId);
    if (!config?.enabled || config.appId !== input.invocation.receivingAppId || !this.isLive(reply))
      return null;
    // Use a detached completed invocation so review cannot replace another running task.
    if (!this.options.adapter.sendMessage) return undefined;
    return this.deliverFinal(
      reply,
      input.text,
      config,
      input.answerEvaluationEnabled,
      input.voiceMessageEnabled === true,
    );
  }

  async sendSubstituteReply(
    target: LarkDeliveryTarget,
    text: string,
    replyMessageId: string,
    replyMode: LarkReplyMode = "thread",
  ): Promise<{ messageId: string | null; threadId: string | null } | null> {
    const config = this.options.config(target.botId);
    const live = () =>
      !this.closed &&
      config?.enabled &&
      this.options.config(target.botId)?.appId === target.appId &&
      this.options.config(target.botId)?.enabled &&
      !this.conversation.isSourceRevoked(target);
    if (!live() || !config) return null;
    const version = createHash("sha256").update(text).digest("hex");
    let first: { messageId: string | null; threadId: string | null } | undefined;
    for (const [index, chunk] of splitLarkText(text).entries()) {
      if (!live()) return null;
      const receipt = await this.conversation.sendText(
        {
          ...target,
          replyInThread: resolveReplyInThread(replyMode, target.replyInThread),
          deliveryId: `${target.deliveryId}:${version}:${index}`,
        },
        config,
        chunk,
        replyMode !== "direct" ? (first?.messageId ?? replyMessageId) : undefined,
      );
      first ??= receipt;
    }
    return live() ? (first ?? null) : null;
  }

  async discard(agentId: string, preserveBinding = false, sourceMessageId?: string): Promise<void> {
    const reply = this.invocations.get(agentId);
    if (!reply || (sourceMessageId && reply.context.messageId !== sourceMessageId)) return;
    // Suppress a completion already awaiting this stream before revocation yields.
    reply.canceled = true;
    const config = this.options.config(reply.context.receivingBotId);
    if (config?.appId === reply.context.receivingAppId)
      await this.revokeReplyStream(reply, config).catch(() => {
        this.options.logger.warn({ agentId }, "Lark discarded stream requires revocation recovery");
      });
    // A replacement registered during revocation owns its own binding and receipts.
    if (!preserveBinding && this.invocations.get(agentId) === reply)
      this.invocations.delete(agentId);
  }

  async handleMessageDeleted(botId: string, event: LarkMessageDeletedEvent): Promise<void> {
    for (const [agentId, reply] of this.invocations) {
      const context = reply.context;
      if (
        context.receivingBotId !== botId ||
        context.receivingAppId !== event.appId ||
        !(
          (context.chatId === event.chatId && context.messageId === event.messageId) ||
          this.conversation.isReplyMessage(this.target(reply), event)
        )
      )
        continue;
      reply.finishing = true;
      reply.canceled = true;
      try {
        await this.notifyCancelled(agentId);
        const active = this.options.agentManager.getAgent(agentId)?.activeForegroundTurnId;
        if (
          reply.turnId &&
          active === reply.turnId &&
          this.options.currentContext(agentId)?.invocationId === context.invocationId
        ) {
          await this.options.agentManager.cancelAgentRun(agentId, { expectedTurnId: reply.turnId });
        }
      } finally {
        if (this.invocations.get(agentId) === reply) this.invocations.delete(agentId);
      }
    }
  }

  private async notifyCancelled(agentId: string): Promise<void> {
    try {
      await this.options.onCancelled(agentId);
    } catch (error) {
      this.options.logger.warn(
        { agentId, err: safeLarkTransportError(error) },
        "Lark cancellation persistence failed",
      );
    }
  }

  async release(agentId: string, sourceMessageId?: string): Promise<void> {
    const reply = this.invocations.get(agentId);
    if (!reply || (sourceMessageId && reply.context.messageId !== sourceMessageId)) return;
    this.invocations.delete(agentId);
    if (reply.stream) await reply.stream.then(async (stream) => stream.halt()).catch(() => {});
  }

  /** 只读查询最终回答评价账本，透传给渠道服务。 */
  listAnswerEvaluations(): LarkAnswerEvaluationRecord[] {
    return this.conversation.listAnswerEvaluations();
  }

  getAnswerEvaluation(carrierId: string): LarkAnswerEvaluationRecord | null {
    return this.conversation.getAnswerEvaluation(carrierId);
  }

  /** 只读查询转人工账本，透传给渠道服务。 */
  listHandoffs(): LarkHandoffRecord[] {
    return this.conversation.listHandoffs();
  }

  getHandoff(handoffId: string): LarkHandoffRecord | null {
    return this.conversation.getHandoff(handoffId);
  }

  async close(): Promise<void> {
    this.closed = true;
    this.invocations.clear();
    await this.conversation.close();
  }
}
