import type { SessionInboundMessage, SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { ProcessManagementService } from "./service.js";
import { redact } from "./store.js";
import type { SessionDelivery, OwnedSubscription } from "../session/owned-subscriptions/index.js";

export class ProcessManagementSession {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private generation = 0;
  private readonly watchers = new Map<
    string,
    { owner: OwnedSubscription; handler: ProcessManagementSession }
  >();
  constructor(
    private readonly service: Pick<ProcessManagementService, "manage">,
    private readonly emit: (message: SessionOutboundMessage) => void,
  ) {}
  dispatch(
    message: SessionInboundMessage,
    delivery?: SessionDelivery,
    source?: object,
  ): Promise<void> | undefined {
    if (message.type !== "process_management.manage.request") return undefined;
    if (delivery && message.action.type === "list" && message.action.subscribe !== undefined) {
      if (!message.action.subscribe)
        return Promise.all(
          [...this.watchers.values()]
            .filter((entry) => !source || entry.owner.source === source)
            .map((entry) => entry.owner.release()),
        ).then(() => this.handle(message, undefined, false));
      const handler = new ProcessManagementSession(this.service, (update) => owner.emit(update));
      const owner = delivery.begin("process-management", undefined, (id) => {
        handler.dispose();
        this.watchers.delete(id);
      });
      this.watchers.set(owner.id, { owner, handler });
      return handler.handle(message, owner);
    }
    return this.handle(message);
  }
  private async handle(
    message: Extract<SessionInboundMessage, { type: "process_management.manage.request" }>,
    owner?: OwnedSubscription,
    manageSubscription = true,
  ): Promise<void> {
    try {
      const result = await this.service.manage(message.action);
      if (
        manageSubscription &&
        message.action.type === "list" &&
        message.action.subscribe !== undefined
      ) {
        this.dispose();
        if (message.action.subscribe) {
          result.subscriptionId = owner?.responseId ?? message.requestId;
          this.watch(result.subscriptionId, result);
        }
      }
      this.emit({
        type: "process_management.manage.response",
        payload: { requestId: message.requestId, result, error: null },
      });
    } catch (error) {
      this.emit({
        type: "process_management.manage.response",
        payload: {
          requestId: message.requestId,
          result: null,
          error: redact(error instanceof Error ? error.message : String(error)),
        },
      });
    }
  }
  dispose() {
    this.generation++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    for (const entry of this.watchers.values()) void entry.owner.release().catch(() => {});
    this.watchers.clear();
  }
  private watch(
    subscriptionId: string,
    initial: import("@getpaseo/protocol/process-management").ProcessManagementResult,
  ) {
    const generation = this.generation;
    const signature = (result: typeof initial) =>
      JSON.stringify({
        ...result,
        subscriptionId: undefined,
        processes: result.processes.map(({ checkedAt: _checkedAt, ...snapshot }) => snapshot),
      });
    let previous = signature(initial);
    const tick = async () => {
      try {
        const result = await this.service.manage({ type: "list" });
        if (generation !== this.generation) return;
        const current = signature(result);
        if (current !== previous) {
          previous = current;
          this.emit({ type: "process_management.changed", payload: { subscriptionId, result } });
        }
      } catch {
        /* Transient observation failures are retried on the next bounded poll. */
      }
      if (generation === this.generation) this.timer = setTimeout(tick, 2000);
    };
    this.timer = setTimeout(tick, 2000);
  }
}
