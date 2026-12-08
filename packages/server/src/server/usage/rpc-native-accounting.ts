import { randomUUID } from "node:crypto";
import type { AgentStreamEvent, AgentUsage } from "../agent/agent-sdk-types.js";
import type { NativeUsageObservation, NativeUsageSample } from "./native-usage-sample.js";

interface SessionStats {
  tokens?: { input?: number; output?: number; cacheRead?: number; cacheWrite?: number };
  cost?: number;
}
interface PollerOptions<S> {
  readStats(): Promise<S>;
  onUsage(usage: AgentUsage, turnId?: string): void;
  onPollError(error: unknown): void;
  scheduler?: { schedulePoll(callback: () => void): () => void };
}
interface UiPoller {
  startTurn(): void;
  stopTurn(): void;
  completeTurn(turnId?: string): Promise<void>;
  refresh?(): Promise<void>;
  close(): void;
}
type Terminal = Extract<
  AgentStreamEvent,
  { type: "turn_completed" | "turn_failed" | "turn_canceled" }
>;
interface Turn {
  turnId: string;
  nativeSessionId?: string;
  model?: string;
  baseline?: { sequence: number; values: Map<NativeUsageObservation["field"], number> };
  recovery: Map<NativeUsageObservation["field"], NativeUsageObservation>;
  readSequence: number;
  sample?: NativeUsageSample;
  finalRead?: Promise<void>;
  epoch: number;
  terminal: boolean;
  deliveryCanceled: boolean;
}

const fields = [
  ["inputTokens", "input"],
  ["cachedInputTokens", "cacheRead"],
  ["cachedWriteTokens", "cacheWrite"],
  ["outputTokens", "output"],
  ["totalCostUsd", "cost"],
] as const;

function values(stats: SessionStats) {
  const result = new Map<NativeUsageObservation["field"], number>();
  for (const [field, native] of fields) {
    const value = native === "cost" ? stats?.cost : stats?.tokens?.[native];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0) result.set(field, value);
  }
  return result;
}

// Statistics are ancillary. A hung RPC must not hold prompt delivery or terminalization forever.
const STATS_WAIT_MS = 1500;
async function boundedRead<S>(read: () => Promise<S>): Promise<S> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      read(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Native accounting stats timed out")),
          STATS_WAIT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keeps the existing UI poller intact; accounting owns native read identity and terminal evidence. */
export class RpcNativeAccountingPoller<S extends SessionStats> {
  private readonly scopeId = randomUUID();
  private sequence = 0;
  private turn?: Turn;
  private closed = false;
  private readonly ui: UiPoller;

  constructor(
    Poller: new (options: PollerOptions<S>) => UiPoller,
    private readonly source: string,
    private readonly options: Omit<PollerOptions<S>, "onUsage"> & {
      onUsage(usage: AgentUsage, turnId?: string, sample?: NativeUsageSample): void;
    },
  ) {
    this.ui = new Poller({
      ...options,
      readStats: () => this.readStats(),
      onUsage: (usage, turnId) => {
        const turn = this.turn;
        options.onUsage(usage, turnId, turn?.sample);
      },
    });
  }

  async startTurn(turnId: string, nativeSessionId?: string | null, model?: string): Promise<void> {
    if (this.closed) return;
    const turn: Turn = {
      turnId,
      nativeSessionId: nativeSessionId ?? undefined,
      model,
      recovery: new Map(),
      readSequence: 0,
      epoch: 0,
      terminal: false,
      deliveryCanceled: false,
    };
    this.turn = turn;
    const sequence = ++this.sequence;
    try {
      const stats = await boundedRead(this.options.readStats);
      if (this.turn === turn && !turn.terminal && !turn.deliveryCanceled && !this.closed)
        turn.baseline = { sequence, values: values(stats) };
    } catch {
      // No baseline is not zero, including when resuming the same native session.
    }
    if (this.turn === turn && this.canDeliver(turnId)) this.ui.startTurn();
  }

  canDeliver(turnId: string): boolean {
    return (
      !this.closed &&
      this.turn?.turnId === turnId &&
      !this.turn.terminal &&
      !this.turn.deliveryCanceled
    );
  }

  cancelPendingDelivery(turnId: string | null): void {
    if (this.turn?.turnId === turnId) this.turn.deliveryCanceled = true;
  }

  stopTurn(): void {
    if (this.turn) {
      this.turn.deliveryCanceled = true;
      this.turn.epoch++;
    }
    this.ui.stopTurn();
  }

  completeTurn(turnId?: string): Promise<void> {
    const turn = this.turn;
    if (turn && turn.turnId === turnId) turn.epoch++;
    const pending = this.ui.completeTurn(turnId);
    if (turn && turn.turnId === turnId) turn.finalRead = pending;
    return pending;
  }

  refresh(): Promise<void> {
    return this.ui.refresh?.() ?? Promise.resolve();
  }

  close(): void {
    this.closed = true;
    this.stopTurn();
    this.ui.close();
  }

  emit(event: AgentStreamEvent, publish: (event: AgentStreamEvent) => void): void {
    if (
      event.type !== "turn_completed" &&
      event.type !== "turn_failed" &&
      event.type !== "turn_canceled"
    ) {
      publish(event);
      return;
    }
    const turn = this.turn;
    if (!turn || turn.turnId !== event.turnId) {
      publish(event);
      return;
    }
    if (turn.terminal) return;
    turn.terminal = true;
    if (event.type === "turn_canceled") {
      this.stopTurn();
      const sample = turn.sample && {
        ...turn.sample,
        observations: turn.sample.observations.map((entry) => ({
          ...entry,
          coverage: "unknown" as const,
        })),
      };
      publish({ ...event, accountingSample: sample });
      return;
    }
    void this.finish(event, turn, publish);
  }

  private async finish(event: Terminal, turn: Turn, publish: (event: AgentStreamEvent) => void) {
    if (turn.finalRead) await turn.finalRead;
    else {
      this.stopTurn();
      try {
        await this.readStats();
      } catch {
        /* no final evidence */
      }
    }
    if (!this.closed)
      publish({
        ...event,
        accountingSample: this.turn === turn ? turn.sample : undefined,
      });
  }

  private async readStats(): Promise<S> {
    const turn = this.turn;
    const epoch = turn?.epoch;
    const sequence = ++this.sequence;
    let stats: S;
    try {
      stats = await boundedRead(this.options.readStats);
    } catch (error) {
      if (turn && this.turn === turn && turn.epoch === epoch && sequence > turn.readSequence) {
        turn.readSequence = sequence;
        turn.sample = undefined;
      }
      throw error;
    }
    if (
      !this.closed &&
      turn &&
      this.turn === turn &&
      turn.epoch === epoch &&
      sequence > turn.readSequence
    ) {
      turn.readSequence = sequence;
      const readings = values(stats);
      const partial = readings.size < fields.length;
      turn.sample = readings.size
        ? {
            turnId: turn.turnId,
            nativeSessionId: turn.nativeSessionId,
            observations: [...readings].flatMap(([field, value]) => {
              const baseline = turn.baseline?.values.get(field);
              const observation: NativeUsageObservation = {
                source: this.source,
                field,
                value,
                sequence,
                basis: "session-cumulative",
                scopeId: this.scopeId,
                generation: { id: this.scopeId, ordinal: 0 },
                coverage: partial ? "main-loop" : "complete",
              };
              if (turn.model) observation.model = turn.model;
              if (baseline !== undefined)
                observation.baseline = { value: baseline, sequence: turn.baseline!.sequence };
              if (field === "totalCostUsd")
                observation.pricing = {
                  kind: "provider-estimate",
                  pricingSource: "unknown",
                  currency: "USD",
                };
              if (baseline !== undefined) return [observation];
              const first = turn.recovery.get(field);
              if (!first) {
                observation.coverage = "unknown";
                turn.recovery.set(field, observation);
                return [observation];
              }
              observation.baseline = { value: first.value, sequence: first.sequence };
              observation.coverage = "main-loop";
              // Carry the unknown prefix even when only the terminal sample reaches the ledger.
              return [first, observation];
            }),
          }
        : undefined;
    }
    return stats;
  }
}
