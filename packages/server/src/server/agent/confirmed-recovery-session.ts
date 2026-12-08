import {
  RecoveryInboundSchema,
  RecoveryOutboundSchema,
  type RecoveryAction,
  type RecoveryRequestMessage,
  type RecoveryResponseMessage,
} from "@getpaseo/protocol/confirmed-recovery-messages";
import type { AgentManager } from "./agent-manager.js";
import type { RecoveryConfirmationContext } from "./confirmed-recovery.js";
import type { StoredAgentRecord } from "./agent-storage.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";

type ActionRequest = Extract<RecoveryRequestMessage, { actionId: string }>;
type WaitRequest = Extract<RecoveryRequestMessage, { type: "agent.recovery.wait.request" }>;
interface RecoverySessionContext extends RecoveryConfirmationContext {
  isCurrentSource: () => boolean;
}
interface Waiting {
  request: WaitRequest;
  source?: object;
  finish: (outcome: "cancelled", silent?: boolean) => void;
}

/** Bounded live observation of an existing durable operation, never an execution engine. */
export class ConfirmedRecoverySession {
  private stopped = false;
  private readonly waiting = new Set<Waiting>();
  constructor(
    private readonly manager: Pick<
      AgentManager,
      | "listAgentRecoveryActions"
      | "getAgentRecoveryAction"
      | "getAgentRecoveryRestoration"
      | "getAgentRecoveryModels"
      | "getAgentRecoveryPolicy"
      | "confirmAgentRecoveryAction"
      | "getAgent"
      | "subscribe"
    >,
    private readonly emit: (message: SessionOutboundMessage, source?: object) => void,
    private readonly context: (type: string, source?: object) => RecoverySessionContext,
    private readonly storedResource: (agentId: string) => Promise<StoredAgentRecord | null>,
  ) {}
  private async resourceExists(agentId: string): Promise<boolean> {
    return !!this.manager.getAgent(agentId) || !!(await this.storedResource(agentId));
  }

  dispatch(message: SessionInboundMessage, source?: object): Promise<void> | undefined {
    if (!message.type.startsWith("agent.recovery.")) return undefined;
    const context = this.context(message.type, source);
    return this.handle(message, context, source).catch(() => {
      this.rejectRequest(message, context, source);
    });
  }

  private rejectRequest(
    message: SessionInboundMessage,
    context: RecoverySessionContext,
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
            error: "Recovery request rejected",
          },
        },
        source,
      );
  }

  private result(request: ActionRequest) {
    return {
      requestId: request.requestId,
      agentId: request.agentId,
      operationId: request.actionId,
      action: this.manager.getAgentRecoveryAction(request.agentId, request.actionId),
      restoration: this.manager.getAgentRecoveryRestoration(request.agentId, request.actionId),
    };
  }

  private reply(message: RecoveryResponseMessage, source?: object): void {
    const action = (value: RecoveryAction): RecoveryAction =>
      value.error === undefined
        ? value
        : {
            ...value,
            error:
              value.status === "accepted"
                ? "Recovery accepted; follow-up work failed"
                : "Recovery outcome could not be confirmed",
          };
    const payload = message.payload;
    // Project only public recovery diagnostics; leave the private durable receipt intact.
    const publicPayload = {
      ...payload,
      ...(payload.error === undefined ? {} : { error: "Recovery request failed" }),
      ...("actions" in payload ? { actions: payload.actions.map(action) } : {}),
      ...("action" in payload && payload.action ? { action: action(payload.action) } : {}),
      ...("restoration" in payload && payload.restoration?.error !== undefined
        ? {
            restoration: {
              ...payload.restoration,
              error: "Original recovery policy restoration requires attention",
            },
          }
        : {}),
    };
    if (!this.stopped)
      this.emit(RecoveryOutboundSchema.parse({ ...message, payload: publicPayload }), source);
  }

  private async handle(
    message: SessionInboundMessage,
    context: RecoverySessionContext,
    source?: object,
  ): Promise<void> {
    const request = RecoveryInboundSchema.parse(message);
    if (this.stopped) throw new Error("Recovery session closed");
    context.assertAuthorized();
    if (request.type === "agent.recovery.wait.cancel.request") {
      const waiting = [...this.waiting].find(
        (entry) =>
          entry.source === source &&
          entry.request.requestId === request.waitRequestId &&
          entry.request.agentId === request.agentId &&
          entry.request.actionId === request.actionId,
      );
      waiting?.finish("cancelled");
      this.reply(
        {
          type: "agent.recovery.wait.cancel.response",
          payload: {
            requestId: request.requestId,
            agentId: request.agentId,
            waitRequestId: request.waitRequestId,
            cancelled: !!waiting,
          },
        },
        source,
      );
      return;
    }
    if (request.type === "agent.recovery.wait.request") {
      await this.wait(request, context, source);
      return;
    }
    if (!(await this.resourceExists(request.agentId)))
      throw new Error("Recovery resource unavailable");
    context.assertAuthorized();
    switch (request.type) {
      case "agent.recovery.list.request": {
        const actions = await this.manager.listAgentRecoveryActions(request.agentId);
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.recovery.list.response",
            payload: {
              requestId: request.requestId,
              agentId: request.agentId,
              actions,
            },
          },
          source,
        );
        return;
      }
      case "agent.recovery.models.request": {
        const live = this.manager.getAgent(request.agentId);
        const stored = live ? null : await this.storedResource(request.agentId);
        const models = live ? await this.manager.getAgentRecoveryModels(request.agentId) : [];
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.recovery.models.response",
            payload: {
              requestId: request.requestId,
              agentId: request.agentId,
              models: models.map(({ provider, id, label }) => ({ provider, id, label })),
              policy: this.manager.getAgentRecoveryPolicy(
                request.agentId,
                stored
                  ? {
                      id: stored.id,
                      config: { model: stored.config?.model },
                      labels: stored.labels,
                    }
                  : undefined,
              ),
            },
          },
          source,
        );
        return;
      }
      case "agent.recovery.confirm.request": {
        if (
          !this.manager.getAgent(request.agentId) ||
          !this.manager.getAgentRecoveryAction(request.agentId, request.actionId)
        )
          throw new Error("Recovery ownership unavailable");
        const action = await this.manager.confirmAgentRecoveryAction(
          request.agentId,
          request.actionId,
          context,
        );
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.recovery.confirm.response",
            payload: {
              ...this.result(request),
              action,
            },
          },
          source,
        );
        return;
      }
      case "agent.recovery.get.request":
      case "agent.recovery.reconcile.request":
        // Authoritative store reads preserve unknown, including ambiguous durable lock ownership.
        this.reply(
          {
            type:
              request.type === "agent.recovery.get.request"
                ? "agent.recovery.get.response"
                : "agent.recovery.reconcile.response",
            payload: this.result(request),
          },
          source,
        );
        return;
    }
  }

  private wait(
    request: WaitRequest,
    context: RecoverySessionContext,
    source?: object,
  ): Promise<void> {
    if (
      this.waiting.size >= 128 ||
      [...this.waiting].some(
        (entry) => entry.source === source && entry.request.requestId === request.requestId,
      )
    )
      throw new Error("Recovery wait capacity or correlation conflict");
    return new Promise<void>((resolve, reject) => {
      let finished = false;
      let ready = false;
      let cancelled = false;
      let checking = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let poll: ReturnType<typeof setInterval> | undefined;
      let unsubscribe: (() => void) | undefined;
      const clean = () => {
        finished = true;
        if (timer) clearTimeout(timer);
        if (poll) clearInterval(poll);
        unsubscribe?.();
        this.waiting.delete(entry);
      };
      const respond = (waitOutcome: "observed" | "timed_out" | "cancelled" | "deleted") => {
        context.assertAuthorized();
        this.reply(
          {
            type: "agent.recovery.wait.response",
            payload: { ...this.result(request), waitOutcome },
          },
          source,
        );
      };
      const finish = (
        waitOutcome: "observed" | "timed_out" | "cancelled" | "deleted",
        discardReply = false,
      ) => {
        if (finished) return;
        cancelled = !ready && !discardReply && waitOutcome === "cancelled";
        clean();
        if (discardReply || cancelled) resolve();
        else if (ready) {
          try {
            respond(waitOutcome);
            resolve();
          } catch (error) {
            reject(error);
          }
        } else reject(new Error("Recovery resource validation deadline exceeded"));
      };
      const entry: Waiting = { request, source, finish };
      const canCompleteCancellation = () =>
        cancelled &&
        !this.stopped &&
        context.isCurrentSource() &&
        ![...this.waiting].some(
          (waiting) => waiting.source === source && waiting.request.requestId === request.requestId,
        );
      const check = async () => {
        if (finished || checking) return;
        checking = true;
        try {
          context.assertAuthorized();
          const exists = await this.resourceExists(request.agentId);
          if (finished) return;
          context.assertAuthorized();
          if (!exists) {
            finish("deleted");
            return;
          }
          const { action, restoration } = this.result(request);
          if (
            !action ||
            ["expired", "error"].includes(action.status) ||
            (action.status === "accepted" && restoration?.status !== "pending")
          )
            finish("observed");
        } catch (error) {
          if (!finished) {
            clean();
            reject(error);
          }
        } finally {
          checking = false;
        }
      };
      this.waiting.add(entry);
      timer = setTimeout(() => finish("timed_out"), request.timeoutMs);
      const setup = async () => {
        try {
          const exists = await this.resourceExists(request.agentId);
          if (finished && !canCompleteCancellation()) return;
          context.assertAuthorized();
          if (!exists) throw new Error("Recovery resource unavailable");
          if (cancelled) {
            // Only the already in-flight lookup may produce an authorized compatibility receipt.
            respond("cancelled");
            return;
          }
          ready = true;
          unsubscribe = this.manager.subscribe(() => {
            void check();
          });
          poll = setInterval(() => {
            void check();
          }, 100);
          void check();
        } catch (error) {
          if (!finished) {
            clean();
            reject(error);
          } else if (canCompleteCancellation()) this.rejectRequest(request, context, source);
        }
      };
      void setup();
    });
  }

  detach(source: object): void {
    for (const entry of this.waiting) if (entry.source === source) entry.finish("cancelled", true);
  }
  stop(): void {
    this.stopped = true;
    for (const entry of this.waiting) entry.finish("cancelled", true);
  }
}
