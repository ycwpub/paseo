import path from "node:path";
import { DurableStore } from "../store.js";
import { runtimeStateSchema, type RuntimeState } from "../../shared/runtime.js";

export class RuntimeService {
  readonly store: DurableStore<RuntimeState>;
  private readonly turns = new Map<
    string,
    { turnId: string | null; startedAt: number; firstTokenAt: number | null }
  >();
  constructor(directory: string) {
    this.store = new DurableStore(path.join(directory, "runtime.json"), runtimeStateSchema, () => ({
      revision: 0,
      metrics: [],
      deferred: [],
      keepAwake: { enabled: false, keepDisplay: false },
    }));
  }
  state() {
    return this.store.read();
  }
  begin(agentId: string, turnId: string | null, startedAt = Date.now()): void {
    this.turns.set(agentId, { turnId, startedAt, firstTokenAt: null });
  }
  firstToken(agentId: string, turnId: string | null, timestamp = Date.now()): void {
    const turn = this.turns.get(agentId);
    if (turn && turn.turnId === turnId && turn.firstTokenAt === null && timestamp >= turn.startedAt)
      turn.firstTokenAt = timestamp;
  }
  async finish(
    agentId: string,
    turnId: string | null,
    finishedAt = Date.now(),
    outputTokens?: number,
  ): Promise<void> {
    const turn = this.turns.get(agentId);
    if (!turn || turn.turnId !== turnId) return;
    this.turns.delete(agentId);
    const tokens =
      typeof outputTokens === "number" && Number.isFinite(outputTokens) && outputTokens >= 0
        ? outputTokens
        : null;
    const generationMs = turn.firstTokenAt === null ? null : finishedAt - turn.firstTokenAt;
    await this.store.update((state) => {
      state.metrics.push({
        agentId,
        ...turn,
        finishedAt,
        outputTokens: tokens,
        ttftMs: turn.firstTokenAt === null ? null : turn.firstTokenAt - turn.startedAt,
        tokensPerSecond:
          tokens === null || generationMs === null || generationMs <= 0
            ? null
            : (tokens * 1000) / generationMs,
      });
      state.metrics = state.metrics.slice(-500);
      state.revision++;
    });
  }
  async defer(agentId: string, options: Record<string, unknown>) {
    return this.store.update((state) => {
      const record = { agentId, options, requestedAt: Date.now() };
      state.deferred = state.deferred.filter((item) => item.agentId !== agentId);
      state.deferred.push(record);
      state.revision++;
      return record;
    });
  }
  async cancel(agentId: string): Promise<void> {
    await this.store.update((state) => {
      state.deferred = state.deferred.filter((item) => item.agentId !== agentId);
      state.revision++;
    });
  }
  async applyDeferred(
    agentId: string,
    apply: (options: Record<string, unknown>) => Promise<void>,
  ): Promise<void> {
    const record = (await this.state()).deferred.find((item) => item.agentId === agentId);
    if (!record) return;
    try {
      await apply(record.options);
      await this.store.update((state) => {
        state.deferred = state.deferred.filter(
          (item) => item.agentId !== agentId || item.requestedAt !== record.requestedAt,
        );
        state.revision++;
      });
    } catch (error) {
      await this.store.update((state) => {
        const current = state.deferred.find(
          (item) => item.agentId === agentId && item.requestedAt === record.requestedAt,
        );
        if (current) current.error = error instanceof Error ? error.message : String(error);
        state.revision++;
      });
      throw error;
    }
  }
}
