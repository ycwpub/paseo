import { createHash, randomUUID } from "node:crypto";
import type { Client, SessionNotification } from "@agentclientprotocol/sdk";
import type {
  NativeAuxiliaryObservation,
  NativeUsageObservation,
  NativeUsageSample,
} from "./native-usage-sample.js";

const PENDING_SESSION_LIMIT = 8;
export interface ACPAccountingAcquisition {
  readonly id: string;
}
export interface ACPAccountingPrompt {
  readonly acquisition: ACPAccountingAcquisition;
  readonly connection: object;
  readonly turnId: string;
  readonly nativeSessionId: string;
  readonly messageId: string;
}
interface AcquisitionState {
  lease: ACPAccountingAcquisition;
  connection?: object;
  sessionId?: string;
  pending: Map<string, unknown>;
  cost?: NativeUsageObservation;
  pendingCost: boolean;
  costTurnId?: string;
  sequence: number;
}
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;
const identity = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 512;
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const boundedIdentity = (value: string) => (value.length <= 128 ? value : hash(value));
function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** Advance validated cost evidence; identity allocation stays outside this pure transition. */
export function transitionACPCost({
  previous,
  sequence,
  amount,
  currency,
  initialScopeId,
  rolloverId,
  generationId,
}: {
  readonly previous?: Readonly<NativeUsageObservation>;
  readonly sequence: number;
  readonly amount: number;
  readonly currency: string;
  readonly initialScopeId: string;
  readonly rolloverId: string;
  readonly generationId: string;
}): NativeUsageObservation {
  const exhausted = sequence >= Number.MAX_SAFE_INTEGER;
  const nextSequence = exhausted ? 1 : sequence + 1;
  const reset =
    exhausted || !previous || amount < previous.value || currency !== previous.pricing?.currency;
  return {
    source: "acp.usage_update.cost",
    field: "totalCostUsd",
    basis: "session-cumulative",
    coverage: "unknown",
    scopeId: exhausted ? `${initialScopeId}:${rolloverId}` : (previous?.scopeId ?? initialScopeId),
    generation: reset ? { id: generationId, ordinal: nextSequence } : previous.generation,
    sequence: nextSequence,
    value: amount,
    pricing: {
      kind: "provider-estimate",
      pricingSource: "unknown",
      currency,
    },
  };
}

/** ACP v1 tokens have unsettled scope; session cost has no prompt ownership contract. */
export class ACPNativeAccounting {
  private current?: AcquisitionState;
  private prompt?: ACPAccountingPrompt;
  private promptCost?: NativeUsageObservation;

  acquire(): ACPAccountingAcquisition {
    const lease = { id: randomUUID() };
    this.current = { lease, pending: new Map(), sequence: 0, pendingCost: false };
    this.prompt = undefined;
    this.promptCost = undefined;
    return lease;
  }

  isCurrent(lease: ACPAccountingAcquisition): boolean {
    return this.current?.lease === lease;
  }

  bindSession(sessionId: string): void {
    const state = this.current;
    if (!state || !identity(sessionId)) return;
    state.sessionId = sessionId;
    const pending = state.pending.get(sessionId);
    state.pending.clear();
    if (pending) this.observeCost(state, sessionId, pending);
  }

  start(
    connection: object,
    turnId: string,
    nativeSessionId: string,
    messageId: string,
  ): ACPAccountingPrompt {
    if (
      !this.current ||
      (this.current.connection && this.current.connection !== connection) ||
      (this.current.sessionId && this.current.sessionId !== nativeSessionId)
    ) {
      this.acquire();
    }
    const state = this.current!;
    state.connection = connection;
    this.bindSession(nativeSessionId);
    const prompt = {
      acquisition: state.lease,
      connection,
      turnId: identity(turnId) ? turnId : hash(turnId),
      nativeSessionId: identity(nativeSessionId) ? nativeSessionId : hash(nativeSessionId),
      messageId: boundedIdentity(messageId),
    };
    this.prompt = prompt;
    this.promptCost = state.pendingCost ? state.cost : undefined;
    state.pendingCost = false;
    return prompt;
  }

  owns(prompt: ACPAccountingPrompt): boolean {
    return this.prompt === prompt && this.current?.lease === prompt.acquisition;
  }

  end(turnId: string): void {
    if (this.prompt?.turnId === turnId) {
      this.prompt = undefined;
      this.promptCost = undefined;
    }
  }

  close(): void {
    this.prompt = undefined;
    this.promptCost = undefined;
    this.current = undefined;
  }

  observe(lease: ACPAccountingAcquisition, notification: SessionNotification): void {
    const state = this.current;
    if (!state || state.lease !== lease || !identity(notification.sessionId)) return;
    if (notification.update.sessionUpdate !== "usage_update") return;
    const cost = object(notification.update.cost);
    if (!cost || !finite(cost.amount) || !identity(cost.currency)) return;
    // New-session notifications can precede its response; only that response verifies the ID.
    if (!state.sessionId) {
      if (state.pending.has(notification.sessionId) || state.pending.size < PENDING_SESSION_LIMIT)
        state.pending.set(notification.sessionId, { amount: cost.amount, currency: cost.currency });
    } else if (state.sessionId === notification.sessionId) {
      this.observeCost(state, notification.sessionId, cost);
    }
  }

  private observeCost(state: AcquisitionState, sessionId: string, raw: unknown): void {
    const cost = object(raw);
    if (!cost || !finite(cost.amount) || !identity(cost.currency)) return;
    const previous = state.cost;
    const costTurnId = this.prompt?.turnId;
    if (
      previous?.value === cost.amount &&
      previous.pricing?.currency === cost.currency &&
      state.costTurnId === costTurnId
    )
      return;
    state.cost = transitionACPCost({
      previous,
      sequence: state.sequence,
      amount: cost.amount,
      currency: cost.currency,
      initialScopeId: `${state.lease.id}:session:${hash(sessionId)}`,
      rolloverId: randomUUID(),
      generationId: randomUUID(),
    });
    state.sequence = state.cost.sequence;
    state.costTurnId = costTurnId;
    if (this.prompt) this.promptCost = state.cost;
    else state.pendingCost = true;
  }

  sample(turnId: string, rawUsage?: unknown): NativeUsageSample | undefined {
    const prompt = this.prompt;
    if (
      !prompt ||
      prompt.turnId !== turnId ||
      !this.owns(prompt) ||
      !identity(turnId) ||
      this.current?.sessionId !== prompt.nativeSessionId
    )
      return;
    const usage = object(rawUsage);
    const evidence = {
      source: "acp.PromptResponse.usage",
      basis: "unknown" as const,
      coverage: "unknown" as const,
      scopeId: `${prompt.acquisition.id}:prompt:${hash(prompt.nativeSessionId)}:${hash(turnId)}:${boundedIdentity(prompt.messageId)}`,
      generation: { id: prompt.acquisition.id, ordinal: 0 },
      sequence: 1,
    };
    const observations: NativeUsageObservation[] = [];
    for (const [native, field] of [
      ["inputTokens", "inputTokens"],
      ["outputTokens", "outputTokens"],
      ["cachedReadTokens", "cachedInputTokens"],
      ["cachedWriteTokens", "cachedWriteTokens"],
    ] as const) {
      const value = usage?.[native];
      if (finite(value)) observations.push({ ...evidence, field, value });
    }
    const auxiliaryObservations: NativeAuxiliaryObservation[] = [];
    for (const [native, field] of [
      ["thoughtTokens", "reasoningOutputTokens"],
      ["totalTokens", "totalTokens"],
    ] as const) {
      const value = usage?.[native];
      if (finite(value)) auxiliaryObservations.push({ ...evidence, field, value });
    }
    // This is retained session evidence, not a call charge or a trusted zero baseline.
    if (this.promptCost)
      observations.push({
        ...this.promptCost,
        generation: { ...this.promptCost.generation },
        pricing: this.promptCost.pricing ? { ...this.promptCost.pricing } : undefined,
      });
    if (!observations.length && !auxiliaryObservations.length) return;
    return {
      turnId,
      nativeSessionId: prompt.nativeSessionId,
      observations,
      ...(auxiliaryObservations.length ? { auxiliaryObservations } : {}),
      unknownCoverage: true,
    };
  }

  client(client: Client, lease: ACPAccountingAcquisition): Client {
    return {
      requestPermission: client.requestPermission.bind(client),
      sessionUpdate: async (notification) => {
        if (!this.isCurrent(lease)) return;
        this.observe(lease, notification);
        await client.sessionUpdate(notification);
      },
      readTextFile: client.readTextFile?.bind(client),
      writeTextFile: client.writeTextFile?.bind(client),
      createTerminal: client.createTerminal?.bind(client),
      terminalOutput: client.terminalOutput?.bind(client),
      releaseTerminal: client.releaseTerminal?.bind(client),
      waitForTerminalExit: client.waitForTerminalExit?.bind(client),
      killTerminal: client.killTerminal?.bind(client),
      extMethod: client.extMethod?.bind(client),
      extNotification: client.extNotification?.bind(client),
    };
  }
}
