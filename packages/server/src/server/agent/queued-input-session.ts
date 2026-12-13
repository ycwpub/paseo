import {
  QueuedInputInboundSchema,
  QueuedInputOutboundSchema,
  type QueuedInputRequestMessage,
  type QueuedInputResponseMessage,
} from "@getpaseo/protocol/queued-input-messages";
import type { AgentManager } from "./agent-manager.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";

interface QueuedInputSessionContext {
  actor: { clientId: string; sessionId: string };
  isCurrentSource: () => boolean;
  assertAuthorized: () => void;
}

/**
 * Source-routed authenticated adapter over the owned daemon queue service.
 * The actor is always derived from the authenticated Session context, never
 * from incoming request fields. Replies and errors are isolated to the
 * requesting source and never expose private prompt/options bytes.
 */
export class QueuedInputSession {
  private stopped = false;
  constructor(
    private readonly manager: Pick<
      AgentManager,
      | "enqueueAgentInput"
      | "listQueuedInputs"
      | "getQueuedInput"
      | "reconcileQueuedInput"
      | "editQueuedInput"
      | "reorderQueuedInputs"
      | "removeQueuedInput"
      | "drainQueuedInputs"
      | "steerQueuedInput"
    >,
    private readonly emit: (message: SessionOutboundMessage, source?: object) => void,
    private readonly context: (
      type: SessionInboundMessage["type"],
      source?: object,
    ) => QueuedInputSessionContext,
  ) {}

  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (!message.type.startsWith("agent.queuedInput.")) return undefined;
    const context = this.context(message.type, source);
    return this.handle(message, context, source).catch(() => {
      this.rejectRequest(message, context, source);
    });
  }

  private rejectRequest(
    message: SessionInboundMessage,
    context: QueuedInputSessionContext,
    source?: object,
  ): void {
    if (
      !this.stopped &&
      context.isCurrentSource() &&
      "requestId" in message &&
      typeof message.requestId === "string"
    )
      this.emit(
        {
          type: "rpc_error",
          payload: {
            requestId: message.requestId,
            requestType: message.type,
            code: "handler_error",
            error: "Queued input request rejected",
          },
        },
        source,
      );
  }

  private reply(message: QueuedInputResponseMessage, source?: object): void {
    if (!this.stopped) this.emit(QueuedInputOutboundSchema.parse(message), source);
  }

  private async handle(
    message: SessionInboundMessage,
    context: QueuedInputSessionContext,
    source?: object,
  ): Promise<void> {
    const request = QueuedInputInboundSchema.parse(message) as QueuedInputRequestMessage;
    if (this.stopped) throw new Error("Queued input session closed");
    context.assertAuthorized();
    switch (request.type) {
      case "agent.queuedInput.enqueue.request": {
        const receipt = await this.manager.enqueueAgentInput(
          request.agentId,
          { inputId: request.inputId, prompt: request.prompt, resources: request.resources },
          context,
        );
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.enqueue.response",
            payload: {
              requestId: request.requestId,
              agentId: request.agentId,
              record: receipt ?? null,
            },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.list.request": {
        const records = await this.manager.listQueuedInputs(request.agentId);
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.list.response",
            payload: { requestId: request.requestId, agentId: request.agentId, records },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.get.request": {
        const record = await this.manager.getQueuedInput(request.agentId, request.inputId);
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.get.response",
            payload: { requestId: request.requestId, agentId: request.agentId, record },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.reconcile.request": {
        const record = await this.manager.reconcileQueuedInput(request.agentId, request.inputId);
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.reconcile.response",
            payload: { requestId: request.requestId, agentId: request.agentId, record },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.edit.request": {
        const record = await this.manager.editQueuedInput(
          request.agentId,
          request.inputId,
          request.revision,
          request.changes,
        );
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.edit.response",
            payload: { requestId: request.requestId, agentId: request.agentId, record },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.reorder.request": {
        await this.manager.reorderQueuedInputs(request.agentId, request.entries);
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.reorder.response",
            payload: { requestId: request.requestId, agentId: request.agentId },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.delete.request": {
        const record = await this.manager.removeQueuedInput(
          request.agentId,
          request.inputId,
          request.revision,
          request.reason ?? "deleted",
        );
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.delete.response",
            payload: { requestId: request.requestId, agentId: request.agentId, record },
          },
          source,
        );
        return;
      }
      case "agent.queuedInput.steer.request": {
        const result = await this.manager.steerQueuedInput(
          request.agentId,
          request.expectedTurnId,
          request.prompt,
        );
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.queuedInput.steer.response",
            payload: {
              requestId: request.requestId,
              agentId: request.agentId,
              expectedTurnId: request.expectedTurnId,
              status: result.status,
            },
          },
          source,
        );
        return;
      }
    }
  }

  detach(_source: object): void {
    // Queue state is durable and source-independent; no per-source timers to release.
  }

  stop(): void {
    this.stopped = true;
  }
}
