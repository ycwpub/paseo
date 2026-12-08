import { createHash, randomUUID } from "node:crypto";
import { costUnits, COST_DECIMAL_EXPONENT } from "./decimal-cost.js";
import { withTimeout } from "../../utils/promise-timeout.js";
import type { AgentStreamEvent } from "../agent/agent-sdk-types.js";
import type {
  NativeAuxiliaryObservation,
  NativeUsageObservation,
  NativeUsageSample,
} from "./native-usage-sample.js";

export const OPENCODE_ACCOUNTING_LIMITS = {
  requests: 16,
  parents: 128,
  steps: 128,
  pending: 64,
  fetches: 8,
  ttlMs: 30 * 60_000,
} as const;
type Field = NativeUsageObservation["field"] | NativeAuxiliaryObservation["field"];
type Values = Partial<Record<Field, number>>;
interface Parent {
  request: string;
  expires: number;
}
interface Step {
  message: string;
  values: Values;
  expires: number;
}
interface Turn {
  id: string;
  scope: string;
  expires: number;
  requests: Map<string, number>;
  parents: Map<string, Parent>;
  steps: Map<string, Step>;
  pending: Map<string, Step>;
  fetched: Set<string>;
  uncertain: Set<Field>;
  sequence: number;
  exhausted: boolean;
}
const object = (raw: unknown): Record<string, unknown> | undefined =>
  raw !== null && typeof raw === "object" && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : undefined;
const identity = (raw: unknown): raw is string =>
  typeof raw === "string" && raw.length > 0 && raw.length <= 512;
const finite = (raw: unknown): raw is number =>
  typeof raw === "number" && Number.isFinite(raw) && raw >= 0;
const hash = (raw: string) => createHash("sha256").update(raw).digest("hex");

/** Used by the collector; exhaustion never creates a fresh billable cursor. */
export function transitionOpenCodeSequence(sequence: number): number | undefined {
  return Number.isSafeInteger(sequence) && sequence >= 0 && sequence < Number.MAX_SAFE_INTEGER
    ? sequence + 1
    : undefined;
}

function values(raw: Record<string, unknown>): Values {
  const tokens = object(raw.tokens);
  const cache = object(tokens?.cache);
  const result: Values = {};
  for (const [field, value] of [
    ["inputTokens", tokens?.input],
    ["outputTokens", tokens?.output],
    ["cachedInputTokens", cache?.read],
    ["cachedWriteTokens", cache?.write],
    ["reasoningOutputTokens", tokens?.reasoning],
    ["totalTokens", tokens?.total],
    ["totalCostUsd", raw.cost],
  ] as const)
    if (finite(value)) result[field] = value;
  return result;
}

/**
 * Root steps only. OpenCode v1.14.46 Session.getUsage computes cost, and
 * feature-plugins/sidebar/context.tsx formats that same aggregate as USD.
 * This establishes native estimate units, not prices, billing or a baseline.
 */
export class OpenCodeNativeAccounting {
  private acquisition: object = {};
  private turn?: Turn;
  constructor(
    private readonly sessionId: string,
    private readonly now = Date.now,
  ) {}

  get lease(): object {
    return this.acquisition;
  }
  reconnect(): void {
    this.acquisition = {};
  }
  close(): void {
    this.reconnect();
    this.turn = undefined;
  }

  start(turnId: string): void {
    this.turn =
      identity(turnId) && identity(this.sessionId)
        ? {
            id: turnId,
            scope: `${randomUUID()}:${hash(this.sessionId)}:${hash(turnId)}`,
            expires: this.now() + OPENCODE_ACCOUNTING_LIMITS.ttlMs,
            requests: new Map(),
            parents: new Map(),
            steps: new Map(),
            pending: new Map(),
            fetched: new Set(),
            uncertain: new Set(),
            sequence: 0,
            exhausted: false,
          }
        : undefined;
  }
  end(turnId: string): void {
    if (this.turn?.id === turnId) this.turn = undefined;
  }
  submit(turnId: string, requestId: string): void {
    const turn = this.current();
    if (!turn || turn.id !== turnId || !identity(requestId)) return;
    if (turn.requests.size >= OPENCODE_ACCOUNTING_LIMITS.requests) return;
    turn.requests.set(requestId, this.now() + OPENCODE_ACCOUNTING_LIMITS.ttlMs);
  }
  reject(turnId: string, requestId: string): void {
    const turn = this.current();
    if (!turn || turn.id !== turnId) return;
    turn.requests.delete(requestId);
    for (const [id, parent] of turn.parents) {
      if (parent.request !== requestId) continue;
      turn.parents.delete(id);
      for (const [key, step] of turn.steps) if (step.message === id) turn.steps.delete(key);
    }
    this.advance(turn);
  }
  isCurrent(lease: object, turnId: string): boolean {
    return this.acquisition === lease && this.current()?.id === turnId;
  }
  ownsMessage(lease: object, turnId: string, messageId: string): boolean {
    const turn = this.current();
    return !!turn && this.isCurrent(lease, turnId) && this.owned(turn, messageId);
  }

  observe(lease: object, event: unknown): void {
    const turn = this.current();
    if (lease !== this.acquisition || !turn) return;
    const record = object(event);
    const properties = object(record?.properties);
    if (record?.type === "message.updated") {
      this.parent(turn, properties?.info);
    } else if (record?.type === "message.part.updated") {
      const part = object(properties?.part);
      if (
        part?.type !== "step-finish" ||
        part.sessionID !== this.sessionId ||
        !identity(part.id) ||
        !identity(part.messageID)
      )
        return;
      const step = {
        message: part.messageID,
        values: values(part),
        expires: this.now() + OPENCODE_ACCOUNTING_LIMITS.ttlMs,
      };
      if (this.owned(turn, step.message)) this.upsert(turn, part.id, step);
      else if (turn.pending.has(part.id) || turn.pending.size < OPENCODE_ACCOUNTING_LIMITS.pending)
        turn.pending.set(part.id, step);
    }
  }
  private parent(turn: Turn, raw: unknown): void {
    const info = object(raw);
    if (
      info?.role !== "assistant" ||
      info.sessionID !== this.sessionId ||
      !identity(info.id) ||
      !identity(info.parentID)
    )
      return;
    if (!turn.parents.has(info.id) && turn.parents.size >= OPENCODE_ACCOUNTING_LIMITS.parents)
      return;
    const previous = turn.parents.get(info.id);
    if (previous && previous.request !== info.parentID) {
      for (const [key, step] of turn.steps) {
        if (step.message !== info.id) continue;
        for (const field of Object.keys(step.values) as Field[]) turn.uncertain.add(field);
        turn.steps.delete(key);
      }
      this.advance(turn);
    }
    turn.parents.set(info.id, {
      request: info.parentID,
      expires: this.now() + OPENCODE_ACCOUNTING_LIMITS.ttlMs,
    });
    for (const [id, step] of turn.pending) {
      if (step.message !== info.id) continue;
      if (this.owned(turn, step.message)) {
        this.upsert(turn, id, step);
        turn.pending.delete(id);
      }
    }
  }
  private owned(turn: Turn, message: string): boolean {
    const request = turn.parents.get(message)?.request;
    return !!request && turn.requests.has(request);
  }
  private upsert(turn: Turn, id: string, step: Step): void {
    const previous = turn.steps.get(id);
    if (previous?.message !== undefined && previous.message !== step.message) {
      for (const field of Object.keys(previous.values) as Field[]) turn.uncertain.add(field);
      this.advance(turn);
      return;
    }
    if (!previous && turn.steps.size >= OPENCODE_ACCOUNTING_LIMITS.steps) return;
    if (previous && JSON.stringify(previous.values) === JSON.stringify(step.values)) return;
    for (const field of Object.keys(previous?.values ?? {}) as Field[]) {
      if (step.values[field] === undefined || step.values[field]! < previous!.values[field]!)
        turn.uncertain.add(field);
    }
    turn.steps.set(id, step);
    this.advance(turn);
  }
  private advance(turn: Turn): void {
    const next = transitionOpenCodeSequence(turn.sequence);
    if (next === undefined) turn.exhausted = true;
    else turn.sequence = next;
  }

  pendingMessageIds(): string[] {
    const turn = this.current();
    if (!turn) return [];
    const ids: string[] = [];
    for (const step of turn.pending.values()) {
      if (turn.fetched.has(step.message)) continue;
      if (turn.fetched.size >= OPENCODE_ACCOUNTING_LIMITS.fetches) break;
      turn.fetched.add(step.message);
      ids.push(step.message);
    }
    return ids;
  }
  resolve(lease: object, turnId: string, messageId: string, raw: unknown): void {
    if (!this.isCurrent(lease, turnId)) return;
    const message = object(raw);
    const info = object(message?.info);
    if (info?.id !== messageId || info.sessionID !== this.sessionId) return;
    this.observe(lease, { type: "message.updated", properties: { info } });
    if (!Array.isArray(message?.parts) || message.parts.length > OPENCODE_ACCOUNTING_LIMITS.steps)
      return;
    for (const part of message.parts) {
      if (object(part)?.messageID !== messageId) continue;
      this.observe(lease, { type: "message.part.updated", properties: { part } });
    }
  }
  async collect(
    lease: object,
    event: unknown,
    fetch: (messageId: string, signal: AbortSignal) => Promise<unknown>,
  ): Promise<void> {
    this.observe(lease, event);
    const turn = this.current();
    if (!turn || lease !== this.acquisition) return;
    await Promise.all(
      this.pendingMessageIds().map(async (id) => {
        const controller = new AbortController();
        try {
          const message = await withTimeout(
            fetch(id, controller.signal),
            250,
            "OpenCode accounting parent",
          );
          if (this.turn === turn) this.resolve(lease, turn.id, id, message);
        } catch {
          // A failed read is not an empty history. Later native parent events can still repair it.
        } finally {
          controller.abort();
        }
      }),
    );
  }
  annotate(event: AgentStreamEvent, turnId: string, nativeEvent: unknown): void {
    if (event.type !== "usage_updated") return;
    const raw = object(nativeEvent);
    const part = object(object(raw?.properties)?.part);
    const nativeStep = raw?.type === "message.part.updated" && part?.type === "step-finish";
    if (!nativeStep && Object.keys(event.usage).every((key) => key.startsWith("contextWindow")))
      event.accountingUsageKind = "context-only";
    else event.accountingSample = this.sample(turnId);
  }
  sample(turnId: string): NativeUsageSample | undefined {
    const turn = this.current();
    if (!turn || turn.id !== turnId) return;
    const totals = new Map<Field, bigint>();
    for (const step of turn.steps.values()) {
      if (!this.owned(turn, step.message)) continue;
      for (const [field, value] of Object.entries(step.values) as [Field, number][])
        totals.set(field, (totals.get(field) ?? 0n) + costUnits(value));
    }
    const observations: NativeUsageObservation[] = [];
    const auxiliaryObservations: NativeAuxiliaryObservation[] = [];
    for (const [field, units] of totals) {
      const value = Number(`${units}e${COST_DECIMAL_EXPONENT}`);
      if (!finite(value)) continue;
      const unknown = turn.exhausted || turn.uncertain.has(field);
      const evidence = {
        source: "opencode.StepFinishPart",
        scopeId: turn.scope,
        generation: { id: turn.scope, ordinal: 0 },
        sequence: turn.sequence,
        basis: unknown ? ("unknown" as const) : ("invocation-cumulative" as const),
        coverage: unknown ? ("unknown" as const) : ("main-loop" as const),
        field,
        value,
      };
      if (field === "totalTokens" || field === "reasoningOutputTokens")
        auxiliaryObservations.push({ ...evidence, field });
      else
        observations.push({
          ...evidence,
          field,
          ...(field === "totalCostUsd"
            ? {
                pricing: {
                  currency: "USD",
                  kind: "provider-estimate" as const,
                  pricingSource: "unknown" as const,
                },
              }
            : {}),
        });
    }
    return {
      turnId,
      nativeSessionId: this.sessionId,
      observations,
      unknownCoverage: true,
      ...(auxiliaryObservations.length ? { auxiliaryObservations } : {}),
    };
  }
  private current(): Turn | undefined {
    const turn = this.turn;
    if (!turn) return;
    const now = this.now();
    if (turn.expires <= now) {
      turn.requests.clear();
      turn.parents.clear();
      turn.steps.clear();
      turn.pending.clear();
      turn.fetched.clear();
      return turn;
    }
    for (const map of [turn.parents, turn.steps, turn.pending])
      for (const [id, value] of map) if (value.expires <= now) map.delete(id);
    for (const [id, expires] of turn.requests) if (expires <= now) turn.requests.delete(id);
    return turn;
  }
}
