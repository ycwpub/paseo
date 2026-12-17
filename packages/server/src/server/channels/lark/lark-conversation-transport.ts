import type { Logger } from "pino";
import { randomUUID } from "node:crypto";
import { LarkRecoveryCards, type LarkRecoveryManager } from "./lark-recovery-cards.js";
import {
  LarkAnswerEvaluationCards,
  type LarkAnswerCardBinding,
  type LarkAnswerCardSender,
  type LarkAnswerEvaluationTarget,
} from "./lark-answer-evaluation-cards.js";
import {
  LarkAnswerEvaluationService,
  type LarkAnswerEvaluationRecord,
} from "./lark-answer-evaluation-service.js";
import {
  LarkHumanHandoffService,
  type LarkHandoffRecord,
  type LarkHandoffSnapshot,
  type LarkHandoffTarget,
} from "./lark-human-handoff-service.js";
import { LarkHandoffCards } from "./lark-handoff-cards.js";
import { LarkDispatchService, type LarkDispatchIntent } from "./lark-dispatch-service.js";
import { LarkDispatchCards } from "./lark-dispatch-cards.js";
import { LarkCardCallbackRouter } from "./lark-card-callback-router.js";
import { LarkRunLiveness } from "./lark-run-liveness.js";
import {
  LarkVoiceSummaryService,
  type LarkVoiceSummaryJob,
  type LarkVoiceSummaryBinding,
  type LarkVoicePreparation,
} from "./lark-voice-summary-service.js";
import { voiceSummarySource } from "./lark-voice-summary-projection.js";
import type { TextToSpeechProvider } from "../../speech/speech-provider.js";
import type { AgentManager, AgentManagerEvent } from "../../agent/agent-manager.js";
import type { AgentPermissionResponse, AgentRunOptions } from "../../agent/agent-sdk-types.js";
import {
  respondToAgentPermission,
  type PermissionResponseAgentManager,
} from "../../agent/permission-response.js";
import type {
  LarkChannelClientAdapter,
  LarkChannelEventSubscription,
} from "./lark-client-adapter.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import { LarkInteractionService, type LarkInteractionBinding } from "./lark-interaction-service.js";
import { LarkDeliveryService, type LarkDeliveryReceipt } from "./lark-delivery-service.js";
import { LarkCardStream } from "./lark-card-stream.js";
import {
  larkTextCard,
  type LarkDeliveryTarget,
  type LarkDeliveryGuard,
  type LarkMessagePayload,
  type LarkMessageDeletedEvent,
  type LarkReactionEvent,
  type LarkCardAction,
  type LarkCardActionResult,
} from "./lark-transport-types.js";
import type { LarkTransportClientFeatures } from "./lark-transport-types.js";
import { safeLarkTransportError } from "./lark-sdk-logger.js";

export function larkAgentEventLogContext(event: AgentManagerEvent) {
  if (event.type === "agent_state") {
    return { eventType: event.type, agentId: event.agent.id };
  }
  if ("agentId" in event) {
    return { eventType: event.type, agentId: event.agentId };
  }
  return { eventType: event.type };
}

export interface LarkConversationBinding extends LarkInteractionBinding {
  config: StoredLarkChannelConfig;
  sourceChatId?: string;
}
export interface LarkConversationTransportOptions {
  adapter: Pick<LarkChannelClientAdapter, "startEvents"> & LarkTransportClientFeatures;
  agentManager: PermissionResponseAgentManager &
    Pick<AgentManager, "subscribe" | "getPendingPermissions"> &
    Partial<Pick<AgentManager, "getRunLivenessConfig"> & LarkRecoveryManager>;
  logger: Logger;
  config?(botId: string): StoredLarkChannelConfig | null;
  receiptsPath: string;
  /** 评价 store 文件路径；提供时启用最终回答评价卡片。 */
  answersPath?: string;
  /** 转人工 store 文件路径；提供时启用转人工确认卡片。 */
  handoffsPath?: string;
  /** 派单账本文件路径；与 dispatchSecretPath 同时提供时启用派单任务卡。 */
  dispatchesPath?: string;
  /** 派单 capability 签名密钥文件路径；与 dispatchesPath 同时提供时启用派单任务卡。 */
  dispatchSecretPath?: string;
  /** 语音总结 store 文件路径；提供时启用渠道语音总结。 */
  voiceSummariesPath?: string;
  /** 解析 TTS provider；返回 null 时语音总结落 unavailable。 */
  resolveTts?: () => TextToSpeechProvider | null;
  resolveVoicePreparation?: (agentId: string) => LarkVoicePreparation;
  /** Return only currently authorized bindings, including pending relay/group processor bindings. */
  resolveBindings(agentId: string): readonly LarkConversationBinding[];
  /** Use false if the channel forwards handleAgentEvent through its own manager subscription. */
  subscribeAgentEvents?: boolean;
  permissionRunOptions?(binding: LarkConversationBinding): AgentRunOptions | undefined;
}

/** Feature-owned channel integration. No second agent or permission lifecycle. */
export class LarkConversationTransport {
  static async open(options: LarkConversationTransportOptions): Promise<LarkConversationTransport> {
    const service = new LarkConversationTransport(options);
    await service.initialize();
    return service;
  }
  async initialize(): Promise<void> {
    return (this.initialization ??= this.initializeInternal());
  }

  private async initializeInternal(): Promise<void> {
    if (this.initialized) return;
    await this.deliveries.initialize();
    this.subscribe();
    this.initialized = true;
  }

  private readonly deliveries: LarkDeliveryService;
  private readonly interactions: LarkInteractionService;
  private readonly subscriptions = new Map<string, LarkChannelEventSubscription>();
  private readonly streams = new Map<string, Promise<LarkCardStream>>();
  private readonly streamControllers = new Map<Promise<LarkCardStream>, AbortController>();
  private readonly ownedSyntheses = new Set<Promise<unknown>>();
  private unsubscribe: () => void = () => {};
  private initialized = false;
  private initialization: Promise<void> | null = null;
  private closed = false;
  private closing: Promise<void> | null = null;
  private readonly runLiveness: LarkRunLiveness;
  private readonly recovery: LarkRecoveryCards | null;
  private readonly answers: LarkAnswerEvaluationCards | null;
  private readonly handoff: LarkHandoffCards | null;
  private readonly dispatch: LarkDispatchCards | null;
  private readonly voice: LarkVoiceSummaryService | null;
  private readonly router: LarkCardCallbackRouter;
  private readonly botTokens = new Map<string, string>();

  constructor(private readonly options: LarkConversationTransportOptions) {
    this.runLiveness = new LarkRunLiveness(
      (id) => {
        if (
          options.agentManager.getRunLivenessConfig?.().enabled !== true ||
          options.agentManager.getPendingPermissions(id).length > 0
        )
          return undefined;
        return options.agentManager.getAgent(id)?.runLiveness;
      },
      options.resolveBindings,
      (binding, reminder, text) => {
        if (!this.findBinding(binding)) return Promise.resolve();
        return this.sendText(
          {
            botId: binding.botId,
            appId: binding.appId,
            chatId: binding.chatId,
            deliveryId: reminder.id,
            sourceMessageId: binding.sourceMessageId,
          },
          binding.config,
          text,
          binding.replyMessageId,
        );
      },
    );
    this.deliveries = new LarkDeliveryService({ filePath: options.receiptsPath });
    this.interactions = new LarkInteractionService({
      getPending: (agentId) => options.agentManager.getPendingPermissions(agentId),
      respond: async (agentId, requestId, response) => this.respond(agentId, requestId, response),
      send: async (binding, card, nonce) => {
        const current = this.findBinding(binding);
        if (!current) throw new Error("Lark interaction binding is no longer authorized");
        return this.send(
          {
            botId: binding.botId,
            appId: binding.appId,
            chatId: binding.chatId,
            deliveryId: `permission:${binding.agentId}:${nonce}`,
            sourceMessageId: binding.sourceMessageId,
          },
          current.config,
          {
            msgType: "interactive",
            content: JSON.stringify(card),
            replyMessageId: binding.replyMessageId,
          },
          undefined,
          () => {
            if (!this.findBinding(binding))
              throw new Error("Lark interaction binding expired before send");
          },
        );
      },
      isAuthorized: (binding) => Boolean(this.findBinding(binding)),
    });
    const manager = options.agentManager;
    this.recovery =
      manager.listAgentRecoveryActions &&
      manager.getAgentRecoveryModels &&
      manager.getAgentRecoveryAction &&
      manager.getAgentRecoveryRestoration &&
      manager.confirmAgentRecoveryAction
        ? new LarkRecoveryCards({
            manager: manager as LarkRecoveryManager,
            token: (botId) => (!this.closed ? this.botTokens.get(botId) : undefined),
            isAuthorized: (binding, deliveryId, messageId) => {
              if (this.closed || !this.findBinding(binding)) return false;
              const target = {
                botId: binding.botId,
                appId: binding.appId,
                chatId: binding.chatId,
                sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
                deliveryId,
              };
              if (this.isSourceRevoked(target)) return false;
              if (!messageId) return true;
              const receipt = this.getReceiptSync(target);
              return receipt?.status === "sent" && receipt.messageId === messageId;
            },
            send: (binding, card, deliveryId) => {
              const current = this.findBinding(binding);
              if (!current) throw new Error("Recovery conversation expired");
              return this.send(
                {
                  botId: binding.botId,
                  appId: binding.appId,
                  chatId: binding.chatId,
                  sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
                  deliveryId,
                },
                current.config,
                {
                  msgType: "interactive",
                  content: JSON.stringify(card),
                  replyMessageId: binding.replyMessageId,
                },
              );
            },
          })
        : null;
    this.answers = options.answersPath
      ? new LarkAnswerEvaluationCards({
          getVoiceBinding: (actionId) => this.voice?.get(actionId)?.binding ?? null,
          getVoiceJob: (actionId) => this.voice?.get(actionId) ?? null,
          cancelVoice: (actionId) => this.voice?.cancel(actionId) ?? null,
          evaluationService: new LarkAnswerEvaluationService({ filePath: options.answersPath }),
          token: (botId) => (!this.closed ? this.botTokens.get(botId) : undefined),
          isAuthorized: (binding, deliveryId, messageId) => {
            if (this.closed) return false;
            if (binding.schedule) {
              const config = this.options.config?.(binding.botId);
              return Boolean(config?.enabled && config.appId === binding.appId);
            }
            const target = {
              botId: binding.botId,
              appId: binding.appId,
              chatId: binding.chatId,
              sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
              sourceChatId: binding.sourceChatId,
              deliveryId,
            };
            if (this.isSourceRevoked(target)) return false;
            if (!messageId) return true;
            const receipt = this.getReceiptSync(target);
            return receipt?.status === "sent" && receipt.messageId === messageId;
          },
          send: (binding, card, deliveryId, guard) => {
            const config = binding.config;
            if (!config) throw new Error("Answer evaluation conversation expired");
            return this.send(
              {
                botId: binding.botId,
                appId: binding.appId,
                chatId: binding.chatId,
                sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
                sourceChatId: binding.sourceChatId,
                deliveryId,
              },
              config,
              {
                msgType: "interactive",
                content: JSON.stringify(card),
                replyMessageId: binding.replyMessageId,
              },
              guard?.signal,
              undefined,
              undefined,
              guard,
            );
          },
          publishVoice: async (binding, answerText, actionId, answerId, operator, expiresAt) => {
            if (!binding.config) throw new Error("Lark answer card config missing");
            return this.beginVoiceSummary(
              { ...binding, config: binding.config },
              { actionId, answerId, operator, revision: 0, summaryText: answerText, expiresAt },
              true,
            );
          },
        })
      : null;
    this.handoff = options.handoffsPath
      ? new LarkHandoffCards({
          handoffService: new LarkHumanHandoffService({ filePath: options.handoffsPath }),
          token: (botId) => (!this.closed ? this.botTokens.get(botId) : undefined),
          isAuthorized: (binding, deliveryId, messageId) => {
            if (this.closed) return false;
            const target = {
              botId: binding.botId,
              appId: binding.appId,
              chatId: binding.chatId,
              sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
              deliveryId,
            };
            if (this.isSourceRevoked(target)) return false;
            if (!messageId) return true;
            const receipt = this.getReceiptSync(target);
            return receipt?.status === "sent" && receipt.messageId === messageId;
          },
          send: (binding, card, deliveryId) => {
            const config = binding.config;
            if (!config) throw new Error("Handoff conversation expired");
            return this.send(
              {
                botId: binding.botId,
                appId: binding.appId,
                chatId: binding.chatId,
                sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
                deliveryId,
              },
              config,
              {
                msgType: "interactive",
                content: JSON.stringify(card),
                replyMessageId: binding.replyMessageId,
              },
            );
          },
        })
      : null;
    this.dispatch =
      options.dispatchesPath && options.dispatchSecretPath
        ? new LarkDispatchCards({
            dispatchService: new LarkDispatchService({
              filePath: options.dispatchesPath,
              secretPath: options.dispatchSecretPath,
            }),
            token: (botId) => (!this.closed ? this.botTokens.get(botId) : undefined),
            isAuthorized: (binding, deliveryId, messageId) => {
              if (this.closed) return false;
              const target = {
                botId: binding.botId,
                appId: binding.appId,
                chatId: binding.chatId,
                sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
                deliveryId,
              };
              if (this.isSourceRevoked(target)) return false;
              if (!messageId) return true;
              const receipt = this.getReceiptSync(target);
              return receipt?.status === "sent" && receipt.messageId === messageId;
            },
            send: (binding, card, deliveryId) => {
              const config = binding.config;
              if (!config) throw new Error("Dispatch conversation expired");
              return this.send(
                {
                  botId: binding.botId,
                  appId: binding.appId,
                  chatId: binding.chatId,
                  sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
                  deliveryId,
                },
                config,
                {
                  msgType: "interactive",
                  content: JSON.stringify(card),
                  replyMessageId: binding.replyMessageId,
                },
              );
            },
          })
        : null;
    this.voice = options.voiceSummariesPath
      ? new LarkVoiceSummaryService({ filePath: options.voiceSummariesPath })
      : null;
    this.router = new LarkCardCallbackRouter({
      recovery: this.recovery
        ? (botId, action) => this.recovery!.handleAction(botId, action)
        : null,
      interactions: (botId, action) => this.interactions.handleAction(botId, action),
      answer: this.answers ? (botId, action) => this.answers!.handleAction(botId, action) : null,
      handoff: this.handoff ? (botId, action) => this.handoff!.handleAction(botId, action) : null,
      dispatch: this.dispatch
        ? (botId, action) => this.dispatch!.handleAction(botId, action)
        : null,
      voice: this.answers
        ? (botId, action) => this.answers!.handleVoiceAction(botId, action)
        : null,
    });
  }

  private subscribe(): void {
    const options = this.options;
    this.unsubscribe =
      options.subscribeAgentEvents === false
        ? () => {}
        : options.agentManager.subscribe(
            (event) => {
              void this.handleAgentEvent(event).catch((error) => {
                options.logger.warn(
                  {
                    ...larkAgentEventLogContext(event),
                    err: safeLarkTransportError(error),
                  },
                  "Lark interaction event delivery failed",
                );
              });
            },
            { replayState: false },
          );
  }

  private async respond(
    agentId: string,
    requestId: string,
    response: AgentPermissionResponse,
  ): Promise<void> {
    const binding = this.options.resolveBindings(agentId)[0];
    if (!binding) throw new Error("Lark permission binding expired");
    const manager = this.options.agentManager;
    const runOptions = this.options.permissionRunOptions?.(binding);
    await respondToAgentPermission({
      agentId,
      requestId,
      response,
      logger: this.options.logger,
      agentManager: {
        getAgent: manager.getAgent.bind(manager),
        tryRunOutOfBand: manager.tryRunOutOfBand.bind(manager),
        hasInFlightRun: manager.hasInFlightRun.bind(manager),
        reloadAgentSession: manager.reloadAgentSession.bind(manager),
        reloadStalePluginSession: manager.reloadStalePluginSession.bind(manager),
        steerOrReplaceActiveTurn: manager.steerOrReplaceActiveTurn.bind(manager),
        streamAgent: (id, prompt, options) =>
          manager.streamAgent(id, prompt, runOptions ?? options),
        replaceAgentRun: (id, prompt, options) =>
          manager.replaceAgentRun(id, prompt, runOptions ?? options),
        respondToPermission: async (id, pendingId, result) => {
          const outcome = await manager.respondToPermission(id, pendingId, result);
          return !this.closed && this.findBinding(binding) ? outcome : undefined;
        },
      },
    });
  }

  private findBinding(binding: LarkInteractionBinding): LarkConversationBinding | undefined {
    return this.options
      .resolveBindings(binding.agentId)
      .find(
        (current) =>
          current.botId === binding.botId &&
          current.appId === binding.appId &&
          current.config.appId === binding.appId &&
          current.chatId === binding.chatId &&
          current.userOpenId === binding.userOpenId &&
          current.agentId === binding.agentId &&
          current.sourceMessageId === binding.sourceMessageId &&
          current.replyMessageId === binding.replyMessageId &&
          current.config.enabled !== false,
      );
  }

  reactionTarget(botId: string, appId: string, messageId: string) {
    return this.interactions.reactionTarget(botId, appId, messageId);
  }

  confirmReaction(
    target: import("./agent-dock/reactions.js").ReactionTarget,
    intent: "confirm" | "reject",
    operator: import("./agent-dock/reactions.js").LarkReaction,
  ) {
    return this.interactions.confirmReaction(target, intent, operator);
  }

  async startBotEvents(
    botId: string,
    config: StoredLarkChannelConfig,
    handler: (event: NormalizedLarkMessageEvent) => Promise<void>,
    onMessageDeleted?: (event: LarkMessageDeletedEvent) => Promise<void>,
    onReaction?: (event: LarkReactionEvent) => Promise<void>,
    onOutputAction?: (action: LarkCardAction) => Promise<LarkCardActionResult>,
  ): Promise<LarkChannelEventSubscription> {
    if (this.closed) throw new Error("Lark conversation transport closed");
    this.subscriptions.get(botId)?.close();
    this.interactions.closeBot(botId);
    this.recovery?.closeBot(botId);
    this.answers?.closeBot(botId);
    this.handoff?.closeBot(botId);
    this.dispatch?.closeBot(botId);
    const token = randomUUID();
    this.botTokens.set(botId, token);
    let active = true;
    const subscription = await this.options.adapter
      .startEvents(config, handler, {
        onReaction: async (event) => {
          if (
            !active ||
            this.closed ||
            this.botTokens.get(botId) !== token ||
            event.appId !== config.appId
          )
            return;
          await onReaction?.(event);
        },
        onCardAction: (action) => {
          if (
            !active ||
            this.closed ||
            this.botTokens.get(botId) !== token ||
            action.appId !== config.appId
          )
            return Promise.resolve({
              toast: { type: "error", content: "This bot connection is no longer active" },
            });
          if (
            (action.value.action === "agent_dock_output" ||
              action.value.kind === "agent_dock_personal_route") &&
            onOutputAction
          )
            return onOutputAction(action);
          return this.router.handleAction(botId, action);
        },
        onMessageDeleted: async (event) => {
          if (
            !active ||
            this.closed ||
            this.botTokens.get(botId) !== token ||
            event.appId !== config.appId
          )
            return;
          await Promise.all([
            this.handleMessageDeleted(botId, config, event),
            onMessageDeleted?.(event),
          ]);
        },
      })
      .catch((error) => {
        active = false;
        if (this.botTokens.get(botId) === token) {
          this.botTokens.delete(botId);
          this.recovery?.closeBot(botId);
          this.interactions.closeBot(botId);
          this.answers?.closeBot(botId);
          this.handoff?.closeBot(botId);
          this.dispatch?.closeBot(botId);
        }
        throw error;
      });
    const owned: LarkChannelEventSubscription = {
      close: () => {
        if (!active) return;
        active = false;
        try {
          subscription.close();
        } finally {
          if (this.subscriptions.get(botId) === owned) {
            this.subscriptions.delete(botId);
            if (this.botTokens.get(botId) === token) this.botTokens.delete(botId);
            this.interactions.closeBot(botId);
            this.recovery?.closeBot(botId);
            this.answers?.closeBot(botId);
            this.handoff?.closeBot(botId);
            this.dispatch?.closeBot(botId);
          }
        }
      },
    };
    if (this.closed || this.botTokens.get(botId) !== token) {
      owned.close();
      throw new Error("Lark conversation transport closed");
    }
    this.subscriptions.set(botId, owned);
    return owned;
  }

  async handleAgentEvent(event: AgentManagerEvent): Promise<void> {
    if (this.closed) return;
    if (event.type === "run_liveness_reminder") {
      await this.runLiveness.reminder(event.reminder);
      return;
    }
    if (event.type === "agent_stream" && event.event.type === "permission_resolved") {
      this.interactions.resolve(event.agentId, event.event.requestId);
      return;
    }
    if (event.type === "agent_state") {
      // The manager removes closed runtimes before publishing their final state.
      if (event.agent.lifecycle === "closed") return;
      await this.publishPending(event.agent.id);
      return;
    }
    if (event.type !== "agent_stream" || event.event.type !== "permission_requested") return;
    const request = event.event.request;
    await Promise.all(
      this.options
        .resolveBindings(event.agentId)
        .map(async (binding) => this.interactions.publish(binding, request)),
    );
  }

  async handleMessageDeleted(
    botId: string,
    config: StoredLarkChannelConfig,
    event: LarkMessageDeletedEvent,
  ): Promise<void> {
    if (this.closed || config.appId !== event.appId) return;
    const targets = await this.deliveries.recallSource(botId, event);
    this.interactions.closeMessage(botId, event.appId, event.chatId, event.messageId);
    this.recovery?.closeMessage(botId, event.appId, event.chatId, event.messageId);
    this.answers?.closeMessage(botId, event.appId, event.chatId, event.messageId);
    this.handoff?.closeMessage(botId, event.appId, event.chatId, event.messageId);
    this.dispatch?.closeMessage(botId, event.appId, event.chatId, event.messageId);
    const outcomes = await Promise.allSettled(
      targets.map(async (target) => {
        const stream = this.streams.get(this.streamKey(target));
        return stream
          ? stream.then(async (active) => active.revoke())
          : this.revoke(target, config);
      }),
    );
    const failedCount = outcomes.filter((outcome) => outcome.status === "rejected").length;
    if (failedCount)
      this.options.logger.warn(
        { failedCount },
        "Lark revoke requires recovery of an unknown delivery outcome",
      );
  }

  async publishPending(agentId: string): Promise<void> {
    if (this.closed) return;
    const bindings = this.options.resolveBindings(agentId);
    if (!bindings.length) return;
    for (const request of this.options.agentManager.getPendingPermissions(agentId)) {
      await Promise.all(
        bindings.map(async (binding) => this.interactions.publish(binding, request)),
      );
    }
    if (!this.closed && this.recovery) {
      await Promise.all(
        this.options.resolveBindings(agentId).map((binding) =>
          this.recovery!.publish(binding).catch(() => {
            this.options.logger.warn("Lark recovery card unavailable");
          }),
        ),
      );
    }
  }

  /** 由渠道层在最终回答投递成功后调用，发布评价卡片；未启用或失败时保持静默。 */
  publishAnswerEvaluation(
    binding: LarkAnswerCardBinding,
    answer: LarkAnswerEvaluationTarget,
    guard?: LarkDeliveryGuard,
    sendAnswer?: LarkAnswerCardSender,
  ) {
    guard?.assertActive();
    if (!this.answers) return Promise.resolve(null);
    return this.answers.publish(binding, answer, guard, sendAnswer);
  }

  /** 发送主动定时结果卡片；缺少卡片运行时返回 null，由渠道层退回普通文本通知。 */
  async publishScheduledAnswerCard(input: {
    scheduleId: string;
    runId: string;
    agentId: string | null;
    botId: string;
    appId: string;
    chatId: string;
    text: string;
    actions: readonly import("@getpaseo/protocol/channel/lark/answer-card-actions").LarkAnswerCardAction[];
    requestId: string;
  }): Promise<{ messageId: string } | null> {
    if (this.closed || !this.answers) return null;
    const config = this.options.config?.(input.botId);
    if (!config || !config.enabled || config.appId !== input.appId)
      throw new Error("飞书机器人未启用");
    const sendMessage = this.options.adapter.sendMessage;
    if (!sendMessage) throw new Error("机器人发送接口不可用");
    return this.answers.publishScheduled(
      {
        scheduleId: input.scheduleId,
        runId: input.runId,
        agentId: input.agentId,
        botId: input.botId,
        appId: input.appId,
        chatId: input.chatId,
        text: input.text,
        actions: input.actions,
        config,
      },
      async (card) => {
        const sent = await sendMessage(config, {
          chatId: input.chatId,
          uuid: input.requestId,
          msgType: "interactive",
          content: JSON.stringify(card),
        });
        return { messageId: sent.messageId, threadId: sent.threadId };
      },
    );
  }

  /** 发布转人工确认卡片；未启用或失败时保持静默。 */
  publishHandoff(
    binding: LarkConversationBinding,
    snapshot: LarkHandoffSnapshot,
    target: LarkHandoffTarget,
  ): Promise<void> {
    if (!this.handoff) return Promise.resolve();
    return this.handoff.publish(binding, snapshot, target);
  }

  /** 发布派单任务卡；未启用时返回 null，启用后返回 reporter 驱动的 capability。 */
  publishDispatch(
    binding: LarkConversationBinding,
    intent: LarkDispatchIntent,
  ): Promise<{ dispatchId: string; capability: string } | null> {
    if (!this.dispatch) return Promise.resolve(null);
    return this.dispatch.publish(binding, intent);
  }

  /** 发布渠道语音总结；未启用时返回 null，启用后由服务落 delivered/unavailable。 */
  publishVoiceSummary(
    binding: LarkConversationBinding,
    input: {
      actionId: string;
      answerId: string;
      operator: { principal: string; unionId: string | null; openId: string | null };
      revision: number;
      summaryText: string;
      expiresAt?: number;
    },
    guard?: LarkDeliveryGuard,
  ): Promise<LarkVoiceSummaryJob | null> {
    return this.requestVoiceSummary(binding, input, false, false, guard);
  }

  beginVoiceSummary(
    binding: LarkConversationBinding,
    input: LarkVoiceSummaryBinding,
    retry = false,
  ): Promise<LarkVoiceSummaryJob | null> {
    return this.requestVoiceSummary(binding, input, true, retry);
  }

  private requestVoiceSummary(
    binding: LarkConversationBinding,
    input: LarkVoiceSummaryBinding,
    timely: boolean,
    retry = false,
    guard?: LarkDeliveryGuard,
  ): Promise<LarkVoiceSummaryJob | null> {
    guard?.assertActive();
    if (this.closed) return Promise.reject(new Error("Lark conversation transport closed"));
    if (!this.voice) return Promise.resolve(null);
    const target: LarkDeliveryTarget = {
      botId: binding.botId,
      appId: binding.appId,
      chatId: binding.chatId,
      deliveryId: `voice:${binding.agentId}:${input.actionId}`,
      sourceMessageId: binding.sourceMessageId ?? binding.replyMessageId,
      sourceChatId: binding.sourceChatId,
    };
    this.assertOwner(target, binding.config);
    const answer = this.answers
      ?.listEvaluations()
      .find(
        (record) =>
          `voice:${record.agentId}:${record.invocationId}:${record.turnId}` === input.actionId &&
          record.invocationId === input.answerId &&
          record.agentId === binding.agentId &&
          record.source.botId === binding.botId &&
          record.source.appId === binding.appId &&
          record.source.chatId === (binding.sourceChatId ?? binding.chatId) &&
          record.source.messageId === (binding.sourceMessageId ?? binding.replyMessageId),
      );
    const source = answer ? voiceSummarySource(answer) : undefined;
    const owned = new Set<Promise<unknown>>();
    const preparation = this.options.resolveVoicePreparation?.(binding.agentId);
    const prepare: LarkVoicePreparation | undefined = preparation
      ? (voiceBinding, signal) => {
          guard?.assertActive();
          const pending = preparation(voiceBinding, signal);
          if (preparation.cancellationSettlesResources) {
            owned.add(pending);
            this.ownedSyntheses.add(pending);
            void pending
              .finally(() => {
                owned.delete(pending);
                this.ownedSyntheses.delete(pending);
              })
              .catch(() => {});
          }
          return pending;
        }
      : undefined;
    if (prepare) prepare.cancellationSettlesResources = preparation?.cancellationSettlesResources;
    const task = this.voice[timely ? "begin" : "start"]({
      retry,
      guard,
      binding: {
        actionId: input.actionId,
        answerId: input.answerId,
        operator: input.operator,
        revision: input.revision,
        summaryText: input.summaryText,
        expiresAt: input.expiresAt,
        ...(source ? { source } : {}),
      },
      prepare,
      resolveReceipt: () => this.getReceiptSync(target)?.messageId ?? null,
      synthesize: async (text, signal) => {
        guard?.assertActive();
        const tts = this.options.resolveTts?.();
        if (!tts) return null;
        const synthesis = tts.synthesizeSpeech(text, signal);
        if (tts.cancellationSettlesResources) {
          owned.add(synthesis);
          this.ownedSyntheses.add(synthesis);
          void synthesis
            .finally(() => {
              owned.delete(synthesis);
              this.ownedSyntheses.delete(synthesis);
            })
            .catch(() => {});
        }
        const result = await synthesis;
        return { stream: result.stream, format: result.format };
      },
      upload: async (audio, format, signal) => {
        signal.throwIfAborted();
        guard?.assertActive();
        const upload = this.options.adapter.uploadFile;
        if (!upload) throw new Error("Lark adapter does not support voice upload");
        if (format !== "opus") throw new Error("Lark voice requires encoded Opus");
        const fileKey = await upload.call(this.options.adapter, binding.config, {
          fileType: "opus",
          fileName: "voice.opus",
          file: audio,
          signal,
        });
        signal.throwIfAborted();
        guard?.assertActive();
        const receipt = await this.send(
          target,
          binding.config,
          {
            msgType: "audio",
            content: JSON.stringify({ file_key: fileKey }),
            replyMessageId: binding.replyMessageId,
          },
          signal,
          undefined,
          undefined,
          guard,
        );
        guard?.assertActive();
        if (!receipt.messageId) throw new Error("Lark voice summary reply is missing message_id");
        return receipt.messageId;
      },
    });
    if (timely) return task;
    return task.finally(async () => {
      await Promise.allSettled(owned);
    });
  }

  private assertOwner(target: LarkDeliveryTarget, config: StoredLarkChannelConfig): void {
    if (target.appId !== config.appId) throw new Error("Lark delivery owner mismatch");
    if (this.closed) throw new Error("Lark conversation transport closed");
  }

  async send(
    target: LarkDeliveryTarget,
    config: StoredLarkChannelConfig,
    payload: LarkMessagePayload,
    signal?: AbortSignal,
    beforeSend?: (uuid: string) => void | Promise<void>,
    onSend?: () => void,
    guard?: LarkDeliveryGuard,
  ): Promise<LarkDeliveryReceipt> {
    this.assertOwner(target, config);
    signal?.throwIfAborted();
    guard?.assertActive();
    const send = this.options.adapter.sendMessage;
    if (!send) throw new Error("Lark adapter does not support durable delivery");
    return this.deliveries.send(
      target,
      payload,
      async (uuid) => {
        signal?.throwIfAborted();
        guard?.assertActive();
        await beforeSend?.(uuid);
        signal?.throwIfAborted();
        guard?.assertActive();
        onSend?.();
        return send.call(this.options.adapter, config, {
          ...payload,
          chatId: target.chatId,
          uuid,
          ...(target.replyInThread === undefined ? {} : { replyInThread: target.replyInThread }),
          ...(signal ? { signal } : {}),
        });
      },
      signal,
    );
  }

  async sendText(
    target: LarkDeliveryTarget,
    config: StoredLarkChannelConfig,
    text: string,
    replyMessageId?: string,
  ): Promise<LarkDeliveryReceipt> {
    return this.send(target, config, {
      msgType: "text",
      content: JSON.stringify({ text }),
      replyMessageId,
    });
  }

  async getReceipt(target: LarkDeliveryTarget): Promise<LarkDeliveryReceipt | null> {
    return await this.deliveries.get(target);
  }

  getReceiptSync(target: LarkDeliveryTarget): LarkDeliveryReceipt | null {
    return this.deliveries.peek(target);
  }

  isSourceRevoked(target: LarkDeliveryTarget): boolean {
    return this.deliveries.isSourceRevoked(target);
  }

  isReplyMessage(target: LarkDeliveryTarget, event: LarkMessageDeletedEvent): boolean {
    return this.deliveries.isReplyMessage(target, event);
  }

  async revokeStream(
    target: LarkDeliveryTarget,
    config: StoredLarkChannelConfig,
    replyMessageId?: string,
  ): Promise<void> {
    try {
      await this.revoke(target, config);
    } catch (error) {
      const receipt = await this.deliveries.get(target);
      if (!receipt || receipt.messageId || receipt.status !== "revoke_requested") throw error;
      await this.recoverRevocation(target, config, {
        msgType: "interactive",
        replyMessageId,
        content: JSON.stringify(
          receipt.cardId ? { type: "card", data: { card_id: receipt.cardId } } : larkTextCard(""),
        ),
      });
    }
  }

  async revoke(target: LarkDeliveryTarget, config: StoredLarkChannelConfig): Promise<void> {
    this.assertOwner(target, config);
    const remove = this.options.adapter.deleteMessage;
    if (!remove) throw new Error("Lark adapter does not support revocation");
    await this.deliveries.revoke(target, (messageId) =>
      remove.call(this.options.adapter, config, messageId),
    );
  }

  async recoverRevocation(
    target: LarkDeliveryTarget,
    config: StoredLarkChannelConfig,
    payload: LarkMessagePayload,
  ): Promise<void> {
    this.assertOwner(target, config);
    const { sendMessage, deleteMessage } = this.options.adapter;
    if (!sendMessage || !deleteMessage)
      throw new Error("Lark adapter does not support revocation recovery");
    await this.deliveries.recoverRevocation(
      target,
      payload,
      (uuid) =>
        sendMessage.call(this.options.adapter, config, { ...payload, chatId: target.chatId, uuid }),
      (messageId) => deleteMessage.call(this.options.adapter, config, messageId),
    );
  }

  async startStream(
    target: LarkDeliveryTarget,
    config: StoredLarkChannelConfig,
    replyMessageId?: string,
  ): Promise<LarkCardStream> {
    target = { ...target, sourceMessageId: target.sourceMessageId ?? replyMessageId };
    this.assertOwner(target, config);
    const key = this.streamKey(target);
    const existing = this.streams.get(key);
    if (existing) return existing;
    if (this.streams.size >= 512) throw new Error("Lark active stream limit reached");
    const api = this.options.adapter;
    const controller = new AbortController();
    const task = LarkCardStream.start(
      {
        create: async (signal) => {
          const id = await this.deliveries.prepareCard(
            target,
            async () => {
              if (!api.createCard) return null;
              try {
                return await api.createCard(config, larkTextCard("", true), signal);
              } catch {
                signal?.throwIfAborted();
                return null;
              }
            },
            signal,
          );
          if (!id) throw new Error("Lark CardKit unavailable");
          return id;
        },
        send: (cardId, signal) =>
          this.send(
            target,
            config,
            {
              msgType: "interactive",
              replyMessageId,
              content: JSON.stringify(
                cardId ? { type: "card", data: { card_id: cardId } } : larkTextCard(""),
              ),
            },
            signal,
          ),
        content: async (id, text, sequence, signal) => {
          if (!api.streamCardContent) throw new Error("Lark CardKit content unavailable");
          await api.streamCardContent(
            config,
            id,
            text,
            sequence,
            `content:${id}:${sequence}`,
            signal,
          );
        },
        finalize: async (id, sequence, summary, signal) => {
          if (!api.finalizeCard) throw new Error("Lark CardKit finalization unavailable");
          await api.finalizeCard(
            config,
            id,
            sequence,
            `settings:${id}:${sequence}`,
            summary,
            signal,
          );
        },
        patch: async (id, text, signal) => {
          if (!api.patchCard) throw new Error("Lark card patch unavailable");
          await api.patchCard(config, id, larkTextCard(text), signal);
        },
        revoke: async () => this.revoke(target, config),
      },
      {
        controller,
        onClosed: () => {
          if (this.streams.get(key) === task) this.streams.delete(key);
          this.streamControllers.delete(task);
        },
      },
    );
    this.streams.set(key, task);
    this.streamControllers.set(task, controller);
    void task.catch(() => {
      if (this.streams.get(key) === task) this.streams.delete(key);
      this.streamControllers.delete(task);
    });
    return task;
  }

  private streamKey(target: LarkDeliveryTarget): string {
    return JSON.stringify([target.botId, target.appId, target.chatId, target.deliveryId]);
  }

  /** 只读查询最终回答评价账本；未启用 answersPath 时返回空。 */
  listAnswerEvaluations(): LarkAnswerEvaluationRecord[] {
    return this.answers?.listEvaluations() ?? [];
  }

  getAnswerEvaluation(carrierId: string): LarkAnswerEvaluationRecord | null {
    return this.answers?.getEvaluation(carrierId) ?? null;
  }

  hasVoiceSummaries(): boolean {
    return !this.closed && this.voice !== null && this.answers !== null;
  }

  listVoiceSummaries(limit = 100): LarkVoiceSummaryJob[] {
    return this.voice?.list(limit) ?? [];
  }

  getVoiceSummary(actionId: string): LarkVoiceSummaryJob | null {
    return this.voice?.get(actionId) ?? null;
  }

  cancelVoiceSummary(actionId: string): LarkVoiceSummaryJob | null {
    return !this.closed ? (this.voice?.cancel(actionId) ?? null) : null;
  }

  onVoiceSummaryChanged(listener: (job: LarkVoiceSummaryJob) => void): () => void {
    return (
      this.voice?.onChanged((job) => {
        if (!this.closed) listener(job);
      }) ?? (() => {})
    );
  }

  /** 只读查询转人工账本；未启用 handoffsPath 时返回空。 */
  listHandoffs(): LarkHandoffRecord[] {
    return this.handoff?.listHandoffs() ?? [];
  }

  getHandoff(handoffId: string): LarkHandoffRecord | null {
    return this.handoff?.getHandoff(handoffId) ?? null;
  }

  close(): Promise<void> {
    if (this.closing) return this.closing;
    this.closed = true;
    const errors: unknown[] = [];
    const closeOwned = (close: () => void) => {
      try {
        close();
      } catch (error) {
        errors.push(error);
      }
    };
    closeOwned(() => this.runLiveness.close());
    closeOwned(() => this.recovery?.close());
    closeOwned(() => this.answers?.close());
    closeOwned(() => this.handoff?.close());
    closeOwned(() => this.dispatch?.close());
    closeOwned(() => this.unsubscribe());
    for (const subscription of this.subscriptions.values()) closeOwned(() => subscription.close());
    this.subscriptions.clear();
    this.botTokens.clear();
    for (const controller of this.streamControllers.values())
      controller.abort(new Error("Lark conversation transport closed"));
    this.streamControllers.clear();
    const draining = [...this.streams.values()].map((task) =>
      task.then(async (stream) => stream.halt()).catch(() => {}),
    );
    this.streams.clear();
    this.closing = Promise.allSettled([
      Promise.resolve().then(() => this.voice?.stop()),
      Promise.allSettled(this.ownedSyntheses),
      ...draining,
    ]).then((results) => {
      if (errors.length) throw errors[0];
      const failed = results.find((result) => result.status === "rejected");
      if (failed?.status === "rejected") throw failed.reason;
      return undefined;
    });
    return this.closing;
  }
}
