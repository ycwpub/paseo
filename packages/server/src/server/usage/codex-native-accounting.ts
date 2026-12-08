import { randomUUID } from "node:crypto";
import { NativeResponseHistory } from "../agent/native-response-history.js";
import type {
  NativeAuxiliaryObservation,
  NativeUsageObservation,
  NativeUsageSample,
} from "./native-usage-sample.js";
import { NATIVE_SAMPLE_OBSERVATION_LIMIT } from "./native-usage-sample.js";

const fields = [
  ["inputTokens", "inputTokens"],
  ["cachedInputTokens", "cachedInputTokens"],
  ["outputTokens", "outputTokens"],
  ["cachedWriteTokens", "cacheWriteInputTokens"],
] as const;
const required = ["inputTokens", "cachedInputTokens", "outputTokens"] as const;
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}
function valid(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
interface Turn {
  id: string;
  nativeId?: string;
  awaitingStart: boolean;
  seen: boolean;
  complete: boolean;
  unknown: boolean;
  baseline: Map<string, { value: number; sequence: number }>;
  observations: Map<string, NativeUsageObservation>;
  auxiliary: Map<string, NativeAuxiliaryObservation>;
}

/** Owns only this runtime's explicit root launches. UI compatibility routing is never evidence. */
export class CodexNativeAccounting {
  private threadId?: string;
  private scopeId = randomUUID();
  private generation = { id: randomUUID(), ordinal: 0 };
  private sequence = 0;
  private fresh = false;
  private previous = new Map<string, { value: number; sequence: number }>();
  private turn?: Turn;
  private readonly retiredNativeIds = new Set<string>();
  private retiredResponseHistory = new NativeResponseHistory();
  private notificationOwnershipUnproven = false;

  acquire(threadId: string, fresh = false): void {
    this.threadId = threadId;
    this.scopeId = randomUUID();
    this.retiredNativeIds.clear();
    this.retiredResponseHistory = new NativeResponseHistory();
    this.notificationOwnershipUnproven = false;
    this.invalidate();
    this.fresh = fresh;
  }

  invalidate(): void {
    this.generation = { id: randomUUID(), ordinal: this.generation.ordinal + 1 };
    this.previous.clear();
    this.fresh = false;
    if (this.turn) {
      this.turn.baseline.clear();
      this.turn.unknown = true;
    }
  }

  begin(turnId: string): void {
    if (this.turn) this.abandon();
    this.turn = {
      id: turnId,
      awaitingStart: false,
      seen: false,
      complete: false,
      unknown: false,
      baseline: new Map(this.previous),
      observations: new Map(),
      auxiliary: new Map(),
    };
  }

  awaitingNativeStart(): void {
    if (this.turn) this.turn.awaitingStart = true;
  }

  unprovenNativeStart(): void {
    if (this.turn) this.turn.awaitingStart = false;
    this.notificationOwnershipUnproven = true;
    this.invalidate();
  }

  ownNativeTurn(threadId: string | null, nativeId: string, logicalTurnId?: string): void {
    const turn = this.turn;
    if (
      !turn ||
      threadId !== this.threadId ||
      !nativeId ||
      this.retiredResponseHistory.mayHaveSeen(nativeId)
    )
      return;
    if (logicalTurnId && turn.id !== logicalTurnId) return;
    if (!logicalTurnId && this.notificationOwnershipUnproven) return;
    if (turn.nativeId === nativeId) return;
    if (!turn.awaitingStart || turn.nativeId) return;
    turn.nativeId = nativeId;
    turn.awaitingStart = false;
  }

  observe(
    threadId: string | null,
    nativeId: string | null,
    tokenUsage: unknown,
  ): NativeUsageSample | undefined {
    const turn = this.turn;
    if (!turn || !nativeId || threadId !== this.threadId || nativeId !== turn.nativeId) return;
    const usage = record(tokenUsage);
    // Context-only UI notifications are not failed native accounting reads.
    if (!usage || !Object.hasOwn(usage, "total")) return;
    const total = record(usage.total);
    if (
      fields.some(([field, native]) => {
        const value = total?.[native];
        const previous =
          turn.observations.get(`${this.generation.ordinal}:${field}`)?.value ??
          turn.baseline.get(field)?.value;
        return valid(value) && previous !== undefined && value < previous;
      })
    )
      this.invalidate();
    turn.seen = true;
    turn.complete = required.every((field) => valid(total?.[field]));
    turn.unknown ||= !turn.complete;
    if (this.sequence === Number.MAX_SAFE_INTEGER) {
      turn.unknown = true;
      turn.complete = false;
      return this.sample();
    }
    const sequence = ++this.sequence;
    for (const [field, native] of fields) this.recordToken(turn, field, total?.[native], sequence);
    for (const field of ["reasoningOutputTokens", "totalTokens"] as const)
      this.recordAuxiliary(turn, field, total?.[field], sequence);
    return this.sample();
  }

  private recordToken(
    turn: Turn,
    field: NativeUsageObservation["field"],
    value: unknown,
    sequence: number,
  ): void {
    const key = `${this.generation.ordinal}:${field}`;
    const old = turn.observations.get(key);
    if (!valid(value)) {
      if (old) {
        turn.unknown = true;
        turn.complete = false;
      }
      return;
    }
    if (old?.value === value) return;
    // Retain the first unproven reading for terminal-only consumers.
    const prefixKey = `${key}:prefix`;
    const needsPrefix = old && !old.baseline && !turn.observations.has(prefixKey);
    if ((!old || needsPrefix) && turn.observations.size >= NATIVE_SAMPLE_OBSERVATION_LIMIT) {
      turn.unknown = true;
      turn.complete = false;
      return;
    }
    if (needsPrefix) {
      turn.observations.delete(key);
      turn.observations.set(prefixKey, old);
    }
    const baseline =
      turn.baseline.get(field) ?? (this.fresh ? { value: 0, sequence: 0 } : undefined);
    turn.observations.set(key, {
      source: "codex.tokenUsage.total",
      scopeId: this.scopeId,
      generation: this.generation,
      field,
      value,
      sequence,
      basis: "session-cumulative",
      coverage: "complete",
      ...(baseline ? { baseline } : {}),
    });
  }

  private recordAuxiliary(
    turn: Turn,
    field: NativeAuxiliaryObservation["field"],
    value: unknown,
    sequence: number,
  ): void {
    if (!valid(value)) return;
    const key = `${this.generation.ordinal}:${field}`;
    const old = turn.auxiliary.get(key);
    if (old?.value === value) return;
    if (!old && turn.auxiliary.size >= NATIVE_SAMPLE_OBSERVATION_LIMIT) {
      turn.unknown = true;
      return;
    }
    turn.auxiliary.set(key, {
      source: "codex.tokenUsage.total",
      scopeId: this.scopeId,
      generation: this.generation,
      field,
      value,
      sequence,
      basis: "session-cumulative",
      coverage: "complete",
    });
  }

  usageKind(
    threadId: string | null,
    nativeId: string | null,
    tokenUsage: unknown,
  ): "context-only" | undefined {
    if (!this.turn || (this.owns(threadId, nativeId) && this.hasTotal(tokenUsage))) return;
    return "context-only";
  }

  hasTotal(tokenUsage: unknown): boolean {
    const usage = record(tokenUsage);
    return !!usage && Object.hasOwn(usage, "total");
  }

  owns(threadId: string | null, nativeId: string | null): boolean {
    return !!nativeId && threadId === this.threadId && nativeId === this.turn?.nativeId;
  }

  hasOwnedNativeTurn(): boolean {
    return !!this.turn?.nativeId;
  }

  finishNative(
    threadId: string | null,
    nativeId: string | null,
    interrupted: boolean,
    continuing = false,
  ): NativeUsageSample | undefined {
    const turn = this.turn;
    if (!turn) return;
    const owned = this.owns(threadId, nativeId);
    if (!owned && nativeId) return;
    const complete = owned && turn.seen && turn.complete && !interrupted;
    turn.unknown ||= !complete;
    const sample = this.sample();
    this.previous.clear();
    if (complete) {
      for (const observation of turn.observations.values())
        if (observation.generation.id === this.generation.id)
          this.previous.set(observation.field, {
            value: observation.value,
            sequence: observation.sequence,
          });
    }
    if (turn.nativeId) this.retire(turn.nativeId);
    this.fresh = false;
    if (!complete) this.invalidate();
    if (continuing) {
      turn.nativeId = undefined;
      turn.seen = false;
      turn.complete = false;
      turn.baseline = new Map(this.previous);
    } else this.turn = undefined;
    return sample;
  }

  abandon(): NativeUsageSample | undefined {
    if (this.turn?.awaitingStart && !this.turn.nativeId) this.notificationOwnershipUnproven = true;
    if (this.turn) this.turn.unknown = true;
    const sample = this.sample();
    if (this.turn?.nativeId) this.retire(this.turn.nativeId);
    this.turn = undefined;
    this.invalidate();
    return sample;
  }

  private retire(nativeId: string): void {
    this.retiredResponseHistory.add(nativeId);
    if (this.retiredNativeIds.has(nativeId)) return;
    if (this.retiredNativeIds.size >= 128) {
      if (!this.notificationOwnershipUnproven) {
        this.notificationOwnershipUnproven = true;
        this.invalidate();
      }
      return;
    }
    this.retiredNativeIds.add(nativeId);
  }

  private sample(): NativeUsageSample | undefined {
    const turn = this.turn;
    if (!turn || (!turn.observations.size && !turn.auxiliary.size)) return;
    return {
      turnId: turn.id,
      nativeSessionId: this.threadId,
      observations: [...turn.observations.values()],
      ...(turn.auxiliary.size ? { auxiliaryObservations: [...turn.auxiliary.values()] } : {}),
      ...(turn.unknown ? { unknownCoverage: true } : {}),
    };
  }
}
