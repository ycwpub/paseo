import { randomUUID } from "node:crypto";
import { MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS } from "@getpaseo/protocol/model-coordination";
import {
  orderedModelCandidates,
  resolveModelScenarioTarget,
  modelScenarioProviderOptions,
  modelScenarioOptionsMatch,
  modelCandidateTarget,
  type ModelCandidate,
  type ModelScenario,
  type ModelScenarioExecutionParameters,
} from "@getpaseo/protocol/model-scenarios";
import type {
  AgentManager,
  AgentManagerEvent,
  AgentSubscriber,
  AgentPromptSubmissionOptions,
  ArkOverloadRetryOutcome,
  ManagedAgent,
} from "../agent/agent-manager.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type {
  AgentPromptInput,
  AgentRunResult,
  AgentStreamEvent,
  AgentTimelineItem,
} from "../agent/agent-sdk-types.js";
import { ForegroundPromptStart, type PendingForegroundRun } from "../agent/agent-run-state.js";
import {
  MODEL_LOCK_ATTEMPT_TIMEOUT_MS,
  MODEL_LOCK_RETRY_INTERVAL_MS,
} from "../model-coordination/lock-policy.js";
import { ModelFailover, isModelConcurrencyLockTimeout } from "./failover.js";
import type { ModelReviewConfig } from "@getpaseo/protocol/model-review";
import { ModelReviewGate } from "../model-review/review-gate.js";
import type { ModelReviewLogger } from "../model-review/reviewer.js";

export const MODEL_ROUTING_LABEL = "lark.modelRouting";
export const MODEL_FAILOVER_CONTINUATION_PROMPT = "继续";

function withModelConcurrencyWait(
  options: AgentPromptSubmissionOptions | undefined,
  waitMs: number | undefined,
): AgentPromptSubmissionOptions | undefined {
  if (waitMs === undefined) return options;
  return { ...options, modelConcurrencyLockWaitMs: waitMs };
}

function candidateKey(candidate: ModelCandidate): string {
  return `${candidate.provider}\u0000${candidate.model}`;
}

function waitForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) {
    signal?.throwIfAborted();
    return Promise.resolve();
  }
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onAbort = () => {
      if (timer) clearTimeout(timer);
      reject(signal?.reason ?? new Error("Aborted"));
    };
    timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    (timer as unknown as { unref?: () => void }).unref?.();
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

function continuationOptions(options?: AgentPromptSubmissionOptions) {
  if (!options) return undefined;
  // A continuation is a new input on the current session, not a resubmission of the
  // user's message, attachments, or an older session binding. Keep cancellation,
  // output constraints and invocation attribution on the logical task.
  const {
    clientMessageId: _clientMessageId,
    uploadedImages: _uploadedImages,
    resumeFrom: _resumeFrom,
    originalSession: _originalSession,
    ...rest
  } = options;
  return rest;
}
interface Route extends ModelScenarioExecutionParameters {
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  thinkingOptionId?: string | null;
  modeId?: string | null;
  review?: ModelReviewConfig | null;
  cwd: string;
}

interface RouteInferenceAgent {
  provider: string;
  cwd: string;
  labels?: Record<string, string> | null;
  config?: {
    model?: string | null;
    thinkingOptionId?: string | null;
    providerOptions?: Record<string, unknown> | null;
    review?: ModelReviewConfig | null;
  } | null;
  effectiveOptions?: Record<string, unknown> | null;
}

function hasFixedTaskRoutingLabel(labels: Record<string, string> | null | undefined): boolean {
  if (!labels) return false;
  return Object.keys(labels).some(
    (key) => key.startsWith("forkSource") || key.startsWith("paseo.schedule-"),
  );
}

/**
 * Ordinary app sessions persist a snapshot of the chosen scenario's primary model rather than
 * its candidate list. When that snapshot still matches a configured scenario's primary candidate
 * (same provider/model and compatible parameters), recover the full candidate route so rate-limit
 * failover works the same as for Lark tasks.
 *
 * Scheduled runs and forked task agents must carry an explicit `lark.modelRouting` label. If it is
 * missing, do not guess a scenario from the primary model: a different multi-model scenario can
 * share the same primary model and add a fallback candidate that bypasses the task's concurrency
 * limit after a lock timeout.
 */
export function inferModelScenarioRoute(
  agent: RouteInferenceAgent,
  scenarios: readonly ModelScenario[],
): Route | null {
  if (hasFixedTaskRoutingLabel(agent.labels)) return null;
  const model = agent.config?.model ?? null;
  if (!model) return null;
  const configuredThinking = agent.config?.thinkingOptionId ?? null;
  for (const scenario of scenarios) {
    let resolved: Route;
    try {
      resolved = resolveModelScenarioTarget(
        { modelScenarioId: scenario.id, cwd: agent.cwd },
        scenarios,
      );
    } catch {
      continue;
    }
    const models = orderedModelCandidates(resolved);
    const primary = models[0];
    if (!primary) continue;
    // Multi-model failover needs the full candidate route; single-model scenarios are only
    // inferred when they carry a reviewer configuration that must run for ordinary sessions.
    if (models.length < 2 && !resolved.review) continue;
    if (primary.provider !== agent.provider || primary.model !== model) continue;
    if (
      !modelScenarioOptionsMatch(
        modelScenarioProviderOptions(resolved),
        agent.config?.providerOptions,
        agent.effectiveOptions,
      )
    )
      continue;
    const expectedThinking = resolved.thinkingOptionId ?? null;
    if (configuredThinking && expectedThinking && configuredThinking !== expectedThinking) continue;
    return { ...resolved, cwd: agent.cwd };
  }
  return null;
}
interface Run {
  pending: Array<{ event: AgentManagerEvent; deliver: () => void }>;
  submitted: boolean;
}
interface LockRetryState {
  ordered: ModelCandidate[];
  skipped: Set<string>;
  deadlines: Map<string, number>;
  lockErrors: Map<string, unknown>;
  maxWaitMs: number;
}
function terminal(event: AgentManagerEvent) {
  return (
    (event.type === "agent_state" && ["error", "idle", "closed"].includes(event.agent.lifecycle)) ||
    (event.type === "agent_stream" &&
      ["turn_failed", "turn_completed", "turn_canceled"].includes(event.event.type))
  );
}
// Failure-only terminal snapshots. When a routed run ultimately succeeds on a later candidate,
// error/turn_failed snapshots left over from a superseded attempt must never be delivered.
function failureTerminal(event: AgentManagerEvent) {
  return (
    (event.type === "agent_state" && event.agent.lifecycle === "error") ||
    (event.type === "agent_stream" && event.event.type === "turn_failed")
  );
}
function eventAgentId(event: AgentManagerEvent): string | null {
  if (event.type === "agent_state") return event.agent.id;
  return "agentId" in event ? event.agentId : null;
}
// Delay the caller's startup failure until all candidates have been tried.
class RoutingPromptStart extends ForegroundPromptStart {
  boundRun: PendingForegroundRun | null = null;
  constructor(
    agentId: string,
    private readonly outer: ForegroundPromptStart,
  ) {
    super(agentId, outer.admit, outer.switchReservationToken);
  }
  override bind(run: PendingForegroundRun) {
    this.boundRun = run;
    void run.turnStartedPromise.then(() => this.outer.bind(run));
  }
  finalFailure() {
    if (this.boundRun) this.outer.bind(this.boundRun);
  }
}

export class LarkModelRouting {
  readonly manager: AgentManager;
  readonly health: ModelFailover;
  private readonly reviewGate: ModelReviewGate;
  private readonly reviewingAgents = new Set<string>();
  private readonly runs = new Map<string, Run>();
  private readonly subscribers = new Set<{
    callback: AgentSubscriber;
    config: Parameters<AgentManager["subscribe"]>[1];
  }>();
  constructor(
    private readonly raw: AgentManager,
    private readonly scenarios: () => readonly ModelScenario[],
    options: {
      refreshTarget?: (
        labels: Record<string, string>,
      ) => (Partial<Omit<Route, "cwd">> & { cwd?: string | null }) | undefined;
      inferRoute?: (agent: ManagedAgent) => Route | null | undefined;
      probe?: (candidate: ModelCandidate, cwd: string, signal: AbortSignal) => Promise<void>;
      probeIntervalMs?: number;
      probeTimeoutMs?: number;
      modelConcurrencyLockWaitMs?: number;
      modelConcurrencyLockRetryIntervalMs?: number;
      resolveModelLockMaxWaitMs?: () => Promise<number | undefined> | number | undefined;
      logger?: ModelReviewLogger;
    } = {},
  ) {
    this.refreshTarget = options.refreshTarget;
    this.inferRoute = options.inferRoute;
    this.reviewGate = new ModelReviewGate({
      manager: raw,
      scenarios,
      logger: options.logger,
      beginSameSessionReview: (agentId) => this.reviewingAgents.add(agentId),
      endSameSessionReview: (agentId) => this.reviewingAgents.delete(agentId),
    });
    this.modelConcurrencyLockWaitMs =
      options.modelConcurrencyLockWaitMs ?? MODEL_LOCK_ATTEMPT_TIMEOUT_MS;
    this.modelConcurrencyLockRetryIntervalMs =
      options.modelConcurrencyLockRetryIntervalMs ?? MODEL_LOCK_RETRY_INTERVAL_MS;
    this.resolveModelLockMaxWaitMs = options.resolveModelLockMaxWaitMs;
    this.health = new ModelFailover(
      options.probe ?? ((candidate, cwd, signal) => this.probe(candidate, cwd, signal)),
      options,
    );
    const overrides: Partial<AgentManager> = {
      runAgent: (id, prompt, submission) => this.run(id, prompt, submission),
      streamAgent: (id, prompt, submission, start) => this.stream(id, prompt, submission, start),
      hasInFlightRun: (id, config) => this.runs.has(id) || raw.hasInFlightRun(id, config),
      subscribe: (callback, config) => {
        const record = { callback, config };
        const unsubscribe = raw.subscribe((event) => {
          const id = eventAgentId(event);
          if (id && this.reviewingAgents.has(id)) return;
          const run = id ? this.runs.get(id) : undefined;
          if (run && terminal(event)) {
            const snapshot =
              event.type === "agent_state" ? { ...event, agent: { ...event.agent } } : event;
            run.pending.push({
              event,
              deliver: () => {
                if (this.subscribers.has(record)) callback(snapshot);
              },
            });
          } else callback(event);
        }, config);
        this.subscribers.add(record);
        return () => {
          this.subscribers.delete(record);
          unsubscribe();
        };
      },
    };
    // Bind every untouched method to the real manager (it owns private runtime state).
    this.manager = new Proxy(raw, {
      get: (target, key) => {
        const override = Reflect.get(overrides, key);
        if (override) return override;
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
  }
  private readonly refreshTarget?: (
    labels: Record<string, string>,
  ) => (Partial<Omit<Route, "cwd">> & { cwd?: string | null }) | undefined;
  private readonly inferRoute?: (agent: ManagedAgent) => Route | null | undefined;
  private readonly modelConcurrencyLockWaitMs: number;
  private readonly modelConcurrencyLockRetryIntervalMs: number;
  private readonly resolveModelLockMaxWaitMs?: () =>
    | Promise<number | undefined>
    | number
    | undefined;
  routeLabels(target: Route): Record<string, string> {
    if (!target.models?.length && !target.modelScenarioId && !target.review) return {};
    return { [MODEL_ROUTING_LABEL]: JSON.stringify(target) };
  }
  private read(labels?: Record<string, string>, agent?: ManagedAgent | null): Route | null {
    const encoded = labels?.[MODEL_ROUTING_LABEL];
    let route: Route | null | undefined;
    if (encoded) {
      const stored = JSON.parse(encoded) as Route;
      const updated = this.refreshTarget?.(labels!);
      route = updated ? { ...stored, ...updated, cwd: stored.cwd } : stored;
    } else if (agent) {
      route = this.inferRoute?.(agent);
      if (!route && agent.config?.review) {
        route = {
          cwd: agent.cwd,
          provider: agent.provider,
          model: agent.config.model ?? null,
          thinkingOptionId: agent.config.thinkingOptionId ?? null,
          review: agent.config.review,
        };
      }
    }
    if (!route) return null;
    return resolveModelScenarioTarget(route, this.scenarios());
  }
  select<T extends Route>(target: T): T {
    const resolved = resolveModelScenarioTarget(target, this.scenarios());
    const models = orderedModelCandidates(resolved);
    const candidate = this.health.select(models, resolved.cwd) ?? models[0];
    return candidate ? modelCandidateTarget(resolved, candidate) : resolved;
  }
  wrapCreate(create: BoundCreateAgentCommand): BoundCreateAgentCommand {
    return async (input) => {
      const route = this.read(input.labels);
      if (!route) return create(input);
      const { result, candidate: createdCandidate } = await this.health.execute(
        orderedModelCandidates(route),
        route.cwd,
        async (candidate) => {
          const selected = modelCandidateTarget(
            {
              ...route,
              thinkingOptionId: route.thinkingOptionId ?? input.config?.thinkingOptionId,
            },
            candidate,
          );
          const config = {
            ...input.config,
            model: candidate.model,
            thinkingOptionId: selected.thinkingOptionId ?? undefined,
            providerOptions: {
              ...Object.fromEntries(
                Object.entries(input.config?.providerOptions ?? {}).filter(
                  ([key]) => !["service_tier", "fast_mode", "plan_mode"].includes(key),
                ),
              ),
              ...modelScenarioProviderOptions(selected),
            },
            ...(candidate.provider !== route.provider ? { modeId: undefined } : {}),
          };
          const created = await create(
            input.kind === "mcp"
              ? {
                  ...input,
                  provider: candidate.provider,
                  config,
                  ...(input.initialPrompt ? { promptFailure: "return-error" as const } : {}),
                }
              : { ...input, config: { ...input.config, ...config, provider: candidate.provider } },
          );
          return { result: created, candidate };
        },
      );
      if (!result.initialPromptError) return result;
      // Once create returned an Agent, its initial input may already have executed
      // tools. Never call create again with the original prompt on another Agent.
      if (!this.health.fail(createdCandidate, route.cwd, result.initialPromptError))
        throw result.initialPromptError;
      await this.run(result.snapshot.id, MODEL_FAILOVER_CONTINUATION_PROMPT);
      return {
        ...result,
        liveSnapshot: this.raw.getAgent(result.snapshot.id) ?? result.liveSnapshot,
        initialPromptStarted: true,
        initialPromptError: null,
      };
    };
  }
  private async prepare(
    id: string,
    candidate: ModelCandidate,
    route: Route,
    prompt: AgentPromptInput,
    continuing = false,
  ): Promise<AgentPromptInput> {
    const agent = this.raw.getAgent(id);
    if (!agent) throw new Error(`Agent not found: ${id}`);
    const selected = modelCandidateTarget(route, candidate);
    const options = modelScenarioProviderOptions(selected);
    const thinking = selected.thinkingOptionId ?? null;
    if (agent.provider !== candidate.provider) {
      if (continuing) throw new Error("Model continuation stopped: Provider changed during task");
      const switched = await this.raw.switchAgentProvider(id, {
        toProvider: candidate.provider,
        model: candidate.model,
        thinkingOptionId: thinking,
        ...(candidate.provider === route.provider && route.modeId ? { modeId: route.modeId } : {}),
        providerOptions: options,
        prompt,
        messageId: `lark-model-switch-${randomUUID()}`,
      });
      return switched.handoffPrompt;
    }
    if (agent.config.model !== candidate.model) await this.raw.setAgentModel(id, candidate.model);
    if ((agent.config.thinkingOptionId ?? null) !== thinking)
      await this.raw.setAgentThinkingOption(id, thinking);
    if (!modelScenarioOptionsMatch(options, agent.config.providerOptions, agent.effectiveOptions)) {
      await this.raw.setAgentOptions(id, {
        ...Object.fromEntries(
          ["service_tier", "fast_mode", "plan_mode"]
            .filter((key) => key in (agent.config.providerOptions ?? {}) && !(key in options))
            .map((key) => [key, null]),
        ),
        ...options,
      });
    }
    return prompt;
  }
  private begin(id: string): Run {
    if (this.runs.has(id)) throw new Error(`Agent ${id} is already running`);
    const run: Run = { pending: [], submitted: false };
    this.runs.set(id, run);
    const agent = this.raw.getAgent(id);
    if (agent)
      this.notify({
        type: "agent_state",
        agent: { ...agent, lifecycle: "running" } as ManagedAgent,
      });
    return run;
  }
  private notify(event: Extract<AgentManagerEvent, { type: "agent_state" | "agent_stream" }>) {
    const id = eventAgentId(event);
    const agent = id ? this.raw.getAgent(id) : undefined;
    for (const { callback, config } of this.subscribers) {
      if (config?.agentId && config.agentId !== id) continue;
      if (!config?.agentId && agent?.internal && !config?.includeInternal) continue;
      callback(event);
    }
  }
  private finish(id: string, run: Run, failure?: unknown) {
    this.runs.delete(id);
    if (failure !== undefined) {
      const agent = this.raw.getAgent(id);
      if (agent) {
        const error = failure instanceof Error ? failure.message : String(failure);
        this.notify({
          type: "agent_stream",
          agentId: id,
          event: { type: "turn_failed", provider: agent.provider, error },
        });
        // These are channel observer snapshots; runtime session state remains owned by raw.
        this.notify({
          type: "agent_state",
          agent: { ...agent, lifecycle: "error", lastError: error } as ManagedAgent,
        });
      }
      return;
    }
    for (const item of run.pending) {
      // A later candidate succeeded: drop failure terminals left by superseded attempts so the
      // channel never observes a transient error lifecycle for a recovered routed run.
      if (failureTerminal(item.event)) continue;
      item.deliver();
    }
  }
  private async modelLockMaxWaitMs(): Promise<number> {
    const configured = await this.resolveModelLockMaxWaitMs?.();
    return typeof configured === "number" && Number.isFinite(configured) && configured >= 0
      ? Math.floor(configured)
      : MODEL_COORDINATION_DEFAULT_LOCK_WAIT_MS;
  }
  private attemptLockWaitMs(deadline: number | undefined): number {
    if (deadline === undefined || deadline === Infinity) return this.modelConcurrencyLockWaitMs;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return 0;
    return Math.min(this.modelConcurrencyLockWaitMs, remaining);
  }
  private candidateFailureError(
    ordered: readonly ModelCandidate[],
    cwd: string,
    lockErrors: ReadonlyMap<string, unknown>,
  ): Error {
    const failures = ordered.map((candidate) => {
      const error = lockErrors.get(candidateKey(candidate)) ?? this.health.errorFor(candidate, cwd);
      const message = error instanceof Error ? error.message : String(error ?? "unavailable");
      return `${candidate.provider}/${candidate.model}: ${message}`;
    });
    return new Error(`所有候选模型不可用：${failures.join("; ")}`);
  }
  private async attemptRunCandidate(params: {
    id: string;
    run: Run;
    route: Route;
    candidate: ModelCandidate;
    prompt: AgentPromptInput;
    options?: AgentPromptSubmissionOptions;
    lockWaitMs?: number;
  }): Promise<AgentRunResult> {
    const { id, run, route, candidate, prompt, options, lockWaitMs } = params;
    options?.startupSignal?.throwIfAborted();
    const nextPrompt = await this.prepare(
      id,
      candidate,
      route,
      run.submitted ? MODEL_FAILOVER_CONTINUATION_PROMPT : prompt,
      run.submitted,
    );
    options?.startupSignal?.throwIfAborted();
    // Clear only after prepare: settling a failed startup can flush late terminal state
    // (e.g. an error lifecycle emitted while switching model/provider drains events) during
    // prepare. Those snapshots belong to the superseded attempt and must not be delivered
    // with the successful fallback.
    run.pending = [];
    const submission = withModelConcurrencyWait(
      run.submitted ? continuationOptions(options) : options,
      lockWaitMs,
    );
    // Mark before invoking the provider: even a rejected start can have accepted
    // input remotely. A later candidate must never resend that input.
    const wasSubmitted = run.submitted;
    run.submitted = true;
    try {
      return await this.raw.runAgent(id, nextPrompt, submission);
    } catch (error) {
      // 获取任务并发锁失败发生在 Provider 接收输入之前，下一个候选可以继续提交原始任务。
      if (!wasSubmitted && isModelConcurrencyLockTimeout(error)) run.submitted = false;
      throw error;
    }
  }
  private async createLockRetryState(ordered: ModelCandidate[]): Promise<LockRetryState> {
    return {
      ordered,
      skipped: new Set<string>(),
      deadlines: new Map<string, number>(),
      lockErrors: new Map<string, unknown>(),
      maxWaitMs: await this.modelLockMaxWaitMs(),
    };
  }
  private pendingLockCandidates(state: LockRetryState, cwd: string): ModelCandidate[] {
    return this.health
      .candidates(state.ordered, cwd)
      .filter((candidate) => !state.skipped.has(candidateKey(candidate)));
  }
  private beginLockAttempt(state: LockRetryState, candidate: ModelCandidate): number | undefined {
    const key = candidateKey(candidate);
    const deadline = state.deadlines.get(key);
    if (deadline !== undefined && Date.now() >= deadline) {
      state.skipped.add(key);
      return undefined;
    }
    if (!state.deadlines.has(key)) {
      state.deadlines.set(key, state.maxWaitMs > 0 ? Date.now() + state.maxWaitMs : Infinity);
    }
    const lockWaitMs = this.attemptLockWaitMs(state.deadlines.get(key));
    if (lockWaitMs <= 0) {
      state.skipped.add(key);
      return undefined;
    }
    return lockWaitMs;
  }
  private expireLockDeadlines(state: LockRetryState): void {
    const now = Date.now();
    for (const candidate of state.ordered) {
      const deadline = state.deadlines.get(candidateKey(candidate));
      if (deadline !== undefined && now >= deadline) state.skipped.add(candidateKey(candidate));
    }
  }
  private handleLockCandidateError(
    run: Run,
    state: LockRetryState,
    candidate: ModelCandidate,
    route: Route,
    error: unknown,
    wasSubmitted: boolean,
  ): void {
    if (isModelConcurrencyLockTimeout(error)) {
      run.submitted = wasSubmitted;
      state.lockErrors.set(candidateKey(candidate), error);
      return;
    }
    if (!this.health.fail(candidate, route.cwd, error)) throw error;
  }
  private async runMultiModel(params: {
    id: string;
    run: Run;
    route: Route;
    ordered: ModelCandidate[];
    prompt: AgentPromptInput;
    options?: AgentPromptSubmissionOptions;
  }): Promise<AgentRunResult> {
    const { id, run, route, ordered, prompt, options } = params;
    const state = await this.createLockRetryState(ordered);
    for (;;) {
      options?.startupSignal?.throwIfAborted();
      const candidates = this.pendingLockCandidates(state, route.cwd);
      if (!candidates.length) {
        throw this.candidateFailureError(ordered, route.cwd, state.lockErrors);
      }
      for (const candidate of candidates) {
        options?.startupSignal?.throwIfAborted();
        const lockWaitMs = this.beginLockAttempt(state, candidate);
        if (lockWaitMs === undefined) continue;
        const wasSubmitted = run.submitted;
        try {
          return await this.attemptRunCandidate({
            id,
            run,
            route,
            candidate,
            prompt,
            options,
            lockWaitMs,
          });
        } catch (error) {
          options?.startupSignal?.throwIfAborted();
          this.handleLockCandidateError(run, state, candidate, route, error, wasSubmitted);
        }
      }
      this.expireLockDeadlines(state);
      if (!this.pendingLockCandidates(state, route.cwd).length) {
        throw this.candidateFailureError(ordered, route.cwd, state.lockErrors);
      }
      await waitForRetry(this.modelConcurrencyLockRetryIntervalMs, options?.startupSignal);
    }
  }
  private async run(id: string, prompt: AgentPromptInput, options?: AgentPromptSubmissionOptions) {
    const agent = this.raw.getAgent(id);
    const route = this.read(agent?.labels, agent);
    if (!route) return this.raw.runAgent(id, prompt, options);
    const run = this.begin(id);
    try {
      const ordered = orderedModelCandidates(route);
      const result =
        ordered.length > 1
          ? await this.runMultiModel({ id, run, route, ordered, prompt, options })
          : await this.health.execute(
              ordered,
              route.cwd,
              (candidate) =>
                this.attemptRunCandidate({ id, run, route, candidate, prompt, options }),
              options?.startupSignal,
              { shouldFailover: (error) => !isModelConcurrencyLockTimeout(error) },
            );
      const reviewed = await this.reviewGate.applyToRun({
        agentId: id,
        prompt,
        result,
        review: route.review,
        options,
        clearPending: () => {
          run.pending = [];
        },
      });
      this.finish(id, run);
      return reviewed;
    } catch (error) {
      const chain = await this.awaitArkOverloadChain(id, run);
      if (chain) return this.resolveArkChain(id, run, chain);
      this.finish(id, run, error);
      throw error;
    }
  }

  /**
   * When every candidate failed but the raw manager armed an Ark same-model wait/retry
   * chain, keep the routed run alive until that chain settles. Buffered terminal snapshots
   * from the exhausted candidates are dropped so they cannot fail the channel task early.
   */
  private async awaitArkOverloadChain(
    id: string,
    run: Run,
  ): Promise<ArkOverloadRetryOutcome | undefined> {
    const chain = this.raw.getArkOverloadRetryChain?.(id);
    if (!chain) return undefined;
    run.pending = [];
    return chain;
  }

  private async resolveArkChain(
    id: string,
    run: Run,
    outcome: ArkOverloadRetryOutcome,
  ): Promise<AgentRunResult> {
    if (outcome.status === "completed") {
      this.finish(id, run);
      return this.buildContinuationRunResult(id);
    }
    this.finish(id, run, outcome.error);
    throw outcome.error;
  }

  private async buildContinuationRunResult(id: string): Promise<AgentRunResult> {
    const agent = this.raw.getAgent(id);
    const [timeline, finalText] = await Promise.all([
      this.raw.getTimeline(id),
      this.raw.getLastAssistantMessage(id),
    ]);
    return {
      sessionId: agent?.persistence?.sessionId ?? "",
      finalText: finalText ?? "",
      timeline,
      canceled: false,
    };
  }
  private async *streamMultiModel(
    id: string,
    run: Run,
    route: Route,
    ordered: ModelCandidate[],
    prompt: AgentPromptInput,
    options: AgentPromptSubmissionOptions | undefined,
    start: ForegroundPromptStart | undefined,
    setLastStart: (start: RoutingPromptStart | undefined) => void,
  ): AsyncGenerator<AgentStreamEvent> {
    const state = await this.createLockRetryState(ordered);
    for (;;) {
      options?.startupSignal?.throwIfAborted();
      const candidates = this.pendingLockCandidates(state, route.cwd);
      if (!candidates.length) {
        throw this.candidateFailureError(ordered, route.cwd, state.lockErrors);
      }
      for (const candidate of candidates) {
        options?.startupSignal?.throwIfAborted();
        const lockWaitMs = this.beginLockAttempt(state, candidate);
        if (lockWaitMs === undefined) continue;
        const attemptStart = start ? new RoutingPromptStart(id, start) : undefined;
        setLastStart(attemptStart);
        const wasSubmitted = run.submitted;
        try {
          const nextPrompt = await this.prepare(
            id,
            candidate,
            route,
            run.submitted ? MODEL_FAILOVER_CONTINUATION_PROMPT : prompt,
            run.submitted,
          );
          options?.startupSignal?.throwIfAborted();
          // Drop late terminal state from the previous attempt's settlement that flushed during
          // prepare (see run() for the full rationale) before streaming this candidate.
          run.pending = [];
          const submission = withModelConcurrencyWait(
            run.submitted ? continuationOptions(options) : options,
            lockWaitMs,
          );
          run.submitted = true;
          yield* this.streamAttempt(id, nextPrompt, submission, attemptStart);
          return;
        } catch (error) {
          options?.startupSignal?.throwIfAborted();
          this.handleLockCandidateError(run, state, candidate, route, error, wasSubmitted);
        }
      }
      this.expireLockDeadlines(state);
      if (!this.pendingLockCandidates(state, route.cwd).length) {
        throw this.candidateFailureError(ordered, route.cwd, state.lockErrors);
      }
      await waitForRetry(this.modelConcurrencyLockRetryIntervalMs, options?.startupSignal);
    }
  }
  private async *streamSingleModel(
    id: string,
    run: Run,
    route: Route,
    ordered: ModelCandidate[],
    prompt: AgentPromptInput,
    options: AgentPromptSubmissionOptions | undefined,
    start: ForegroundPromptStart | undefined,
    setLastStart: (start: RoutingPromptStart | undefined) => void,
  ): AsyncGenerator<AgentStreamEvent> {
    const candidates = this.health.candidates(ordered, route.cwd);
    if (!candidates.length) await this.health.execute(ordered, route.cwd, async () => {});
    for (const candidate of candidates) {
      options?.startupSignal?.throwIfAborted();
      const attemptStart = start ? new RoutingPromptStart(id, start) : undefined;
      setLastStart(attemptStart);
      const wasSubmitted = run.submitted;
      try {
        const nextPrompt = await this.prepare(
          id,
          candidate,
          route,
          run.submitted ? MODEL_FAILOVER_CONTINUATION_PROMPT : prompt,
          run.submitted,
        );
        options?.startupSignal?.throwIfAborted();
        // Drop late terminal state from the previous attempt's settlement that flushed during
        // prepare (see run() for the full rationale) before streaming this candidate.
        run.pending = [];
        const submission = run.submitted ? continuationOptions(options) : options;
        run.submitted = true;
        yield* this.streamAttempt(id, nextPrompt, submission, attemptStart);
        return;
      } catch (error) {
        options?.startupSignal?.throwIfAborted();
        if (isModelConcurrencyLockTimeout(error)) {
          run.submitted = wasSubmitted;
          throw error;
        }
        if (!this.health.fail(candidate, route.cwd, error)) throw error;
      }
    }
    throw this.health.failureError(ordered, route.cwd);
  }
  private async *stream(
    id: string,
    prompt: AgentPromptInput,
    options?: AgentPromptSubmissionOptions,
    start?: ForegroundPromptStart,
  ): AsyncGenerator<AgentStreamEvent> {
    const agent = this.raw.getAgent(id);
    const route = this.read(agent?.labels, agent);
    if (!route) {
      if (start !== undefined) yield* this.raw.streamAgent(id, prompt, options, start);
      else if (options !== undefined) yield* this.raw.streamAgent(id, prompt, options);
      else yield* this.raw.streamAgent(id, prompt);
      return;
    }
    const run = this.begin(id);
    let failure: unknown;
    let lastStart: RoutingPromptStart | undefined;
    const setLastStart = (next: RoutingPromptStart | undefined) => {
      lastStart = next;
    };
    const collected: AgentTimelineItem[] = [];
    try {
      options?.startupSignal?.throwIfAborted();
      const ordered = orderedModelCandidates(route);
      const events =
        ordered.length > 1
          ? this.streamMultiModel(id, run, route, ordered, prompt, options, start, setLastStart)
          : this.streamSingleModel(id, run, route, ordered, prompt, options, start, setLastStart);
      for await (const event of events) {
        if (event.type === "timeline") collected.push(event.item);
        yield event;
      }
      if (route.review || agent?.config?.review) {
        const timeline = collected.length > 0 ? collected : await this.raw.getTimeline(id);
        await this.reviewGate.applyToStream({
          agentId: id,
          prompt,
          timeline,
          review: route.review,
          options,
          clearPending: () => {
            run.pending = [];
          },
        });
      }
    } catch (error) {
      const decision = await this.resolveStreamFailure(id, run, error, lastStart);
      if (decision.status === "completed") {
        // The raw manager ran the 继续 continuation; its events reached subscribers.
        failure = undefined;
        return;
      }
      failure = decision.error;
      throw decision.error;
    } finally {
      this.finish(id, run, failure);
    }
  }

  /**
   * After every candidate failed, await the Ark same-model retry chain. Returns a decision:
   * `completed` means the chain succeeded and the generator can end normally; `failed` carries
   * the terminal error (original failure when no chain exists) to surface via finish/throw.
   */
  private async resolveStreamFailure(
    id: string,
    run: Run,
    error: unknown,
    lastStart: RoutingPromptStart | undefined,
  ): Promise<{ status: "completed" } | { status: "failed"; error: unknown }> {
    const outcome = await this.awaitArkOverloadChain(id, run);
    if (!outcome) {
      lastStart?.finalFailure();
      return { status: "failed", error };
    }
    if (outcome.status === "completed") return { status: "completed" };
    lastStart?.finalFailure();
    return { status: "failed", error: outcome.error };
  }
  private async *streamAttempt(
    id: string,
    prompt: AgentPromptInput,
    options?: AgentPromptSubmissionOptions,
    start?: ForegroundPromptStart,
  ): AsyncGenerator<AgentStreamEvent> {
    let failure: Extract<AgentStreamEvent, { type: "turn_failed" }> | undefined;
    for await (const event of this.raw.streamAgent(id, prompt, options, start)) {
      if (event.type === "turn_failed") failure = event;
      else {
        yield event;
      }
    }
    if (failure)
      throw new Error([failure.error, failure.code, failure.diagnostic].filter(Boolean).join("; "));
  }
  private async probe(candidate: ModelCandidate, cwd: string, signal: AbortSignal) {
    let agent: ManagedAgent | undefined;
    const cancel = () => {
      if (agent) void this.raw.cancelAgentRun(agent.id).catch(() => {});
    };
    signal.addEventListener("abort", cancel, { once: true });
    try {
      signal.throwIfAborted();
      agent = await this.raw.createAgent(
        {
          provider: candidate.provider,
          model: candidate.model,
          thinkingOptionId: candidate.thinkingOptionId ?? undefined,
          providerOptions: modelScenarioProviderOptions(candidate),
          cwd,
          internal: true,
          systemPrompt:
            "This is a model health check. Reply exactly OK. Do not call tools or modify files.",
          mcpServers: {},
        },
        undefined,
        {
          workspaceId: undefined,
          background: true,
          selectedMcpServerIds: [],
          selectedSkillIds: [],
          labels: { "lark.modelProbe": "true" },
        },
      );
      if (signal.aborted) {
        cancel();
        signal.throwIfAborted();
      }
      const result = await this.raw.runAgent(agent.id, "Reply OK.", { startupSignal: signal });
      if (result.canceled || !result.finalText.trim())
        throw new Error("Model health probe produced no response");
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", cancel);
      if (agent) await this.raw.archiveAgent(agent.id).catch(() => {});
    }
  }
  stop() {
    this.health.stop();
  }
}
