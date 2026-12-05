import type { Logger } from "pino";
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
  type LarkMessagePayload,
  type LarkMessageDeletedEvent,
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
}
export interface LarkConversationTransportOptions {
  adapter: Pick<LarkChannelClientAdapter, "startEvents"> & LarkTransportClientFeatures;
  agentManager: PermissionResponseAgentManager &
    Pick<AgentManager, "subscribe" | "getPendingPermissions">;
  logger: Logger;
  receiptsPath: string;
  /** Return only currently authorized bindings, including pending relay/group processor bindings. */
  resolveBindings(agentId: string): readonly LarkConversationBinding[];
  /** Use false if the channel forwards handleAgentEvent through its own manager subscription. */
  subscribeAgentEvents?: boolean;
  permissionRunOptions?(binding: LarkConversationBinding): AgentRunOptions | undefined;
}

/** Feature-owned channel integration. No second agent or permission lifecycle. */
export class LarkConversationTransport {
  private readonly deliveries: LarkDeliveryService;
  private readonly interactions: LarkInteractionService;
  private readonly subscriptions = new Map<string, LarkChannelEventSubscription>();
  private readonly streams = new Map<string, Promise<LarkCardStream>>();
  private readonly unsubscribe: () => void;
  private closed = false;

  constructor(private readonly options: LarkConversationTransportOptions) {
    this.deliveries = new LarkDeliveryService({ filePath: options.receiptsPath });
    this.interactions = new LarkInteractionService({
      getPending: (agentId) => options.agentManager.getPendingPermissions(agentId),
      respond: (agentId, requestId, response) => this.respond(agentId, requestId, response),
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
        );
      },
      isAuthorized: (binding) => Boolean(this.findBinding(binding)),
    });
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

  async startBotEvents(
    botId: string,
    config: StoredLarkChannelConfig,
    handler: (event: NormalizedLarkMessageEvent) => Promise<void>,
    onMessageDeleted?: (event: LarkMessageDeletedEvent) => Promise<void>,
  ): Promise<LarkChannelEventSubscription> {
    if (this.closed) throw new Error("Lark conversation transport closed");
    this.subscriptions.get(botId)?.close();
    this.interactions.closeBot(botId);
    let active = true;
    const subscription = await this.options.adapter.startEvents(config, handler, {
      onCardAction: (action) =>
        active && !this.closed
          ? this.interactions.handleAction(botId, action)
          : Promise.resolve({
              toast: { type: "error", content: "This bot connection is no longer active" },
            }),
      onMessageDeleted: async (event) => {
        if (!active || this.closed || event.appId !== config.appId) return;
        await Promise.all([
          this.handleMessageDeleted(botId, config, event),
          onMessageDeleted?.(event),
        ]);
      },
    });
    const owned: LarkChannelEventSubscription = {
      close: () => {
        if (!active) return;
        active = false;
        subscription.close();
        if (this.subscriptions.get(botId) === owned) {
          this.subscriptions.delete(botId);
          this.interactions.closeBot(botId);
        }
      },
    };
    if (this.closed) {
      owned.close();
      throw new Error("Lark conversation transport closed");
    }
    this.subscriptions.set(botId, owned);
    return owned;
  }

  async handleAgentEvent(event: AgentManagerEvent): Promise<void> {
    if (this.closed) return;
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
        .map((binding) => this.interactions.publish(binding, request)),
    );
  }

  async handleMessageDeleted(
    botId: string,
    config: StoredLarkChannelConfig,
    event: LarkMessageDeletedEvent,
  ): Promise<void> {
    if (this.closed || config.appId !== event.appId) return;
    const targets = this.deliveries.recallSource(botId, event);
    this.interactions.closeMessage(botId, event.appId, event.chatId, event.messageId);
    const outcomes = await Promise.allSettled(
      targets.map((target) => {
        const stream = this.streams.get(this.streamKey(target));
        return stream ? stream.then((active) => active.revoke()) : this.revoke(target, config);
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
      await Promise.all(bindings.map((binding) => this.interactions.publish(binding, request)));
    }
  }

  private assertOwner(target: LarkDeliveryTarget, config: StoredLarkChannelConfig): void {
    if (target.appId !== config.appId) throw new Error("Lark delivery owner mismatch");
    if (this.closed) throw new Error("Lark conversation transport closed");
  }

  async send(
    target: LarkDeliveryTarget,
    config: StoredLarkChannelConfig,
    payload: LarkMessagePayload,
  ): Promise<LarkDeliveryReceipt> {
    this.assertOwner(target, config);
    const send = this.options.adapter.sendMessage;
    if (!send) throw new Error("Lark adapter does not support durable delivery");
    return this.deliveries.send(target, payload, (uuid) =>
      send.call(this.options.adapter, config, { ...payload, chatId: target.chatId, uuid }),
    );
  }

  sendText(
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

  getReceipt(target: LarkDeliveryTarget): LarkDeliveryReceipt | null {
    return this.deliveries.get(target);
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
      const receipt = this.deliveries.get(target);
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

  startStream(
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
    const task = LarkCardStream.start(
      {
        create: async () => {
          const id = await this.deliveries.prepareCard(target, async () => {
            if (!api.createCard) return null;
            try {
              return await api.createCard(config, larkTextCard("", true));
            } catch {
              return null;
            }
          });
          if (!id) throw new Error("Lark CardKit unavailable");
          return id;
        },
        send: (cardId) =>
          this.send(target, config, {
            msgType: "interactive",
            replyMessageId,
            content: JSON.stringify(
              cardId ? { type: "card", data: { card_id: cardId } } : larkTextCard(""),
            ),
          }),
        content: async (id, text, sequence) => {
          if (!api.streamCardContent) throw new Error("Lark CardKit content unavailable");
          await api.streamCardContent(config, id, text, sequence, `content:${id}:${sequence}`);
        },
        finalize: async (id, sequence, summary) => {
          if (!api.finalizeCard) throw new Error("Lark CardKit finalization unavailable");
          await api.finalizeCard(config, id, sequence, `settings:${id}:${sequence}`, summary);
        },
        patch: async (id, text) => {
          if (!api.patchCard) throw new Error("Lark card patch unavailable");
          await api.patchCard(config, id, larkTextCard(text));
        },
        revoke: () => this.revoke(target, config),
      },
      {
        onClosed: () => {
          if (this.streams.get(key) === task) this.streams.delete(key);
        },
      },
    );
    this.streams.set(key, task);
    void task.catch(() => {
      this.streams.delete(key);
    });
    return task;
  }

  private streamKey(target: LarkDeliveryTarget): string {
    return JSON.stringify([target.botId, target.appId, target.chatId, target.deliveryId]);
  }

  close(): Promise<void> {
    if (this.closed) return Promise.resolve();
    this.closed = true;
    this.unsubscribe();
    for (const subscription of this.subscriptions.values()) subscription.close();
    this.subscriptions.clear();
    const draining = [...this.streams.values()].map((task) =>
      task.then((stream) => stream.halt()).catch(() => {}),
    );
    this.streams.clear();
    return Promise.all(draining).then(() => undefined);
  }
}
