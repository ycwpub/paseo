import path from "node:path";
import { createHash } from "node:crypto";
import type { Logger } from "pino";
import type { AgentManager, AgentManagerEvent } from "../../agent/agent-manager.js";
import { getAgentStreamEventTurnId } from "../../agent/agent-sdk-types.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import { LarkConversationTransport } from "./lark-conversation-transport.js";
import type { LarkCardStream } from "./lark-card-stream.js";
import type { LarkDeliveryTarget, LarkMessageDeletedEvent } from "./lark-transport-types.js";
import { splitLarkText } from "./lark-message-format.js";
import type { TextToSpeechProvider } from "../../speech/speech-provider.js";
import type { LarkAnswerEvaluationRecord } from "./lark-answer-evaluation-service.js";
import type { LarkHandoffRecord } from "./lark-human-handoff-service.js";
import type { LarkVoicePreparation } from "./lark-voice-summary-service.js";

interface InvocationReply {
  context: LarkInvocationContext;
  replyMessageId: string;
  formatDraft?: (text: string) => string;
  owner: "sender" | "oauth";
  turnId?: string;
  previousTurnId?: string;
  draft: string;
  stream?: Promise<LarkCardStream>;
  finishing: boolean;
  canceled: boolean;
  streamingDisabled: boolean;
  deliveryChatId?: string;
}

export interface LarkChannelTransportOptions {
  paseoHome: string;
  adapter: LarkChannelClientAdapter;
  agentManager: AgentManager;
  logger: Logger;
  currentContext(agentId: string): LarkInvocationContext | null;
  config(botId: string): StoredLarkChannelConfig | null;
  authorizedOpenId(context: LarkInvocationContext, owner: "sender" | "oauth"): string | null;
  onCancelled(agentId: string): void;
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
        if (!reply || reply.finishing || !this.isLive(reply)) return [];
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
  ): boolean {
    if (!context.agentId || this.closed) return false;
    for (const [agentId, entry] of this.invocations) {
      if (entry.context.expiresAt <= Date.now()) {
        this.invocations.delete(agentId);
        if (entry.stream) void entry.stream.then((stream) => stream.halt()).catch(() => {});
      }
    }
    const reply: InvocationReply = {
      context,
      replyMessageId,
      owner,
      formatDraft,
      draft: "",
      finishing: false,
      canceled: false,
      streamingDisabled: false,
      // Registration precedes the new prompt, so the foreground turn still belongs to its predecessor.
      previousTurnId:
        this.invocations.get(context.agentId)?.turnId ??
        this.options.agentManager.getAgent(context.agentId)?.activeForegroundTurnId ??
        undefined,
    };
    if (!this.isLive(reply)) return false;
    const previous = this.invocations.get(context.agentId);
    if (previous?.stream) void previous.stream.then((stream) => stream.halt()).catch(() => {});
    if (!previous && this.invocations.size >= 512)
      throw new Error("Lark active invocation limit reached");
    this.invocations.set(context.agentId, reply);
    return true;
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
    };
  }

  private isLive(reply: InvocationReply): boolean {
    return (
      !this.closed &&
      !reply.canceled &&
      reply.context.expiresAt > Date.now() &&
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
    if (this.closed) return;
    try {
      await this.conversation.handleAgentEvent(event);
    } catch {
      this.options.logger.warn({ eventType: event.type }, "Lark permission card delivery failed");
    }
    if (event.type !== "agent_stream") return;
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
      this.options.onCancelled(event.agentId);
      await this.discard(event.agentId, true);
      return;
    }
    if (reply.finishing) return;
    if (
      event.event.type !== "timeline" ||
      event.event.item.type !== "assistant_message" ||
      !reply.formatDraft ||
      reply.streamingDisabled
    )
      return;
    await this.updateDraft(reply, event.event.item.text);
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
    const marker = reply.draft.lastIndexOf("<");
    const safeDraft =
      marker >= 0 && !reply.draft.slice(marker).includes(">")
        ? reply.draft.slice(0, marker)
        : reply.draft;
    if (!safeDraft.trim() || safeDraft.includes("<paseo-no-substitute-answer")) return;
    const text = reply.formatDraft(safeDraft);
    if (!text.trim()) return;
    try {
      reply.stream ??= this.conversation.startStream(
        this.target(reply),
        config,
        reply.replyMessageId,
      );
      const stream = await reply.stream;
      if (this.isLive(reply) && !reply.finishing) stream.setText(text);
    } catch {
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
  ): Promise<{ messageId: string | null; threadId: string | null } | null | undefined> {
    const reply = this.invocations.get(agentId);
    if (reply && sourceMessageId && reply.context.messageId !== sourceMessageId) return null;
    if (!reply) {
      // Durable delivery requires its original binding; legacy fallback would bypass recall.
      if (this.closed || this.options.adapter.sendMessage) return null;
      const context = this.options.currentContext(agentId);
      return context && this.sourceRevoked(context) ? null : undefined;
    }
    reply.finishing = true;
    if (destination) {
      reply.deliveryChatId = destination.chatId;
      reply.replyMessageId = destination.replyMessageId;
    }
    const config = this.options.config(reply.context.receivingBotId);
    if (!this.isLive(reply) || !config?.enabled || config.appId !== reply.context.receivingAppId)
      return null;
    if (!this.options.adapter.sendMessage) return undefined;
    try {
      return await this.deliverFinal(reply, text, config);
    } catch {
      this.options.logger.warn(
        { agentId },
        "Lark final delivery failed; receipt retained for retry",
      );
      return null;
    }
  }

  private async deliverFinal(
    reply: InvocationReply,
    text: string,
    config: StoredLarkChannelConfig,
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
      );
      await this.publishVoiceSummary(reply, text, config);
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
        first?.messageId ?? reply.replyMessageId,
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
      );
      await this.publishVoiceSummary(reply, text, config);
    }
    return first ?? null;
  }

  /** 最终回答投递成功后发布评价卡片；字段缺失或发布失败一律静默跳过。 */
  private async publishAnswerEvaluation(
    reply: InvocationReply,
    delivery: { messageId: string; cardId: string | null; threadId: string | null },
    config: StoredLarkChannelConfig,
    text: string,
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
          chatId: context.chatId,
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
        },
      );
    } catch {
      this.options.logger.warn(
        { agentId: context.agentId },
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

  async sendSubstituteReply(
    target: LarkDeliveryTarget,
    text: string,
    replyMessageId: string,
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
        { ...target, deliveryId: `${target.deliveryId}:${version}:${index}` },
        config,
        chunk,
        first?.messageId ?? replyMessageId,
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
      this.options.onCancelled(agentId);
      const active = this.options.agentManager.getAgent(agentId)?.activeForegroundTurnId;
      if (
        reply.turnId &&
        active === reply.turnId &&
        this.options.currentContext(agentId)?.invocationId === context.invocationId
      ) {
        await this.options.agentManager.cancelAgentRun(agentId, { expectedTurnId: reply.turnId });
      }
      if (this.invocations.get(agentId) === reply) this.invocations.delete(agentId);
    }
  }

  async release(agentId: string, sourceMessageId?: string): Promise<void> {
    const reply = this.invocations.get(agentId);
    if (!reply || (sourceMessageId && reply.context.messageId !== sourceMessageId)) return;
    this.invocations.delete(agentId);
    if (reply.stream) await reply.stream.then((stream) => stream.halt()).catch(() => {});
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
