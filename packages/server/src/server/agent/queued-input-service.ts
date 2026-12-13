import {
  QueuedInputStore,
  type QueuedInputActor,
  type QueuedInputProjection,
  type QueuedInputRecord,
  type QueuedInputResources,
} from "./queued-input-store.js";

export type QueuedInputDelivery =
  | { status: "accepted"; nativeTurnId: string }
  // The adapter proves no provider submission occurred (for example, busy admission).
  | { status: "deferred" }
  | { status: "unavailable" }
  | { status: "rejected"; error?: string };

export interface QueuedInputEnqueueRequest {
  inputId: string;
  prompt: string | unknown[];
  resources: QueuedInputResources;
}

export interface QueuedInputServiceOptions {
  runtimeGeneration: () => string;
  deliver: (record: QueuedInputRecord) => Promise<QueuedInputDelivery>;
  reconcile?: (record: QueuedInputProjection) => Promise<{ nativeTurnId: string } | null>;
}

/**
 * Owned daemon queue service. Durable acceptance is independent of the native
 * worker: enqueue returns once the private record is persisted. Drain holds a
 * single worker per agent and writes the delivering intent before any native
 * effect; unproven acceptance becomes unknown and is never replayed.
 */
export class QueuedInputService {
  private stopped = false;
  private readonly held = new Set<string>();

  constructor(
    private readonly store: QueuedInputStore,
    private readonly options: QueuedInputServiceOptions,
  ) {}

  isStopped(): boolean {
    return this.stopped;
  }

  async enqueue(
    agentId: string,
    input: QueuedInputEnqueueRequest,
    actor: QueuedInputActor,
  ): Promise<QueuedInputProjection> {
    if (this.stopped) throw new Error("Queued input service is stopped");
    return this.store.enqueue({
      inputId: input.inputId,
      agentId,
      prompt: input.prompt,
      resources: input.resources,
      options: {},
      origin: { runtimeGeneration: this.options.runtimeGeneration(), turnId: "" },
      actor,
    });
  }

  async get(agentId: string, inputId: string): Promise<QueuedInputProjection | null> {
    return this.store.get(agentId, inputId);
  }

  async list(agentId: string): Promise<QueuedInputProjection[]> {
    return this.store.list(agentId);
  }

  async reconcile(agentId: string, inputId: string): Promise<QueuedInputProjection | null> {
    const record = await this.store.get(agentId, inputId);
    if (record?.status !== "unknown" || !this.options.reconcile) return record;
    const evidence = await this.options.reconcile(record);
    if (!evidence) return this.store.get(agentId, inputId);
    return this.store.recordDeliveryEvidence(
      agentId,
      inputId,
      record.revision,
      evidence.nativeTurnId,
    );
  }

  async edit(
    agentId: string,
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
  ): Promise<QueuedInputProjection> {
    return this.store.edit(agentId, inputId, revision, changes);
  }

  async reorder(
    agentId: string,
    entries: Array<{ inputId: string; revision: number }>,
  ): Promise<void> {
    await this.store.reorder(agentId, entries);
  }

  async remove(
    agentId: string,
    inputId: string,
    revision: number,
    reason: string,
  ): Promise<QueuedInputProjection> {
    return this.store.remove(agentId, inputId, revision, reason);
  }

  async drain(agentId: string): Promise<void> {
    const owner = await this.store.acquireWorker(agentId);
    if (!owner) return;
    this.held.add(owner);
    try {
      await this.store.recover(owner);
      for (;;) {
        if (this.stopped) return;
        const next = (await this.store.list(agentId)).find((record) => record.status === "queued");
        if (!next) return;
        let intent: QueuedInputRecord;
        try {
          intent = await this.store.beginDelivery(
            owner,
            next.inputId,
            next.revision,
            this.options.runtimeGeneration(),
          );
        } catch (error) {
          if (
            error instanceof Error &&
            (error.message === "revision" ||
              error.message === "queued" ||
              error.message === "not found")
          ) {
            continue;
          }
          throw error;
        }
        if (this.stopped) return;
        let outcome: QueuedInputDelivery;
        try {
          outcome = await this.options.deliver(intent);
        } catch {
          await this.finishUnknown(owner, intent);
          return;
        }
        if (this.stopped) return;
        if (outcome.status === "deferred") {
          await this.store.finishDelivery(owner, intent.inputId, intent.revision, "queued");
          return;
        } else if (outcome.status === "accepted") {
          await this.store.finishDelivery(
            owner,
            intent.inputId,
            intent.revision,
            "delivered",
            outcome.nativeTurnId,
          );
          // A turn_started acceptance means the native turn is still running in
          // the background; delivering the next queued item immediately would
          // collide with the active run. The settledPromise hook re-enters drain
          // once the turn settles.
          break;
        } else {
          // Unavailable or rejected without documented native proof: never replay.
          await this.finishUnknown(owner, intent);
          return;
        }
      }
    } finally {
      this.held.delete(owner);
      await this.store.releaseWorker(owner);
    }
  }

  private async finishUnknown(owner: string, intent: QueuedInputRecord): Promise<void> {
    try {
      await this.store.finishDelivery(owner, intent.inputId, intent.revision, "unknown");
    } catch {
      // The delivering intent stays durable and is reopened as unknown by recover.
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    const owners = [...this.held];
    this.held.clear();
    for (const owner of owners) await this.store.releaseWorker(owner);
  }
}
