import { randomUUID } from "node:crypto";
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
  ManagedAgent,
} from "../agent/agent-manager.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import type { AgentPromptInput, AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { ForegroundPromptStart, type PendingForegroundRun } from "../agent/agent-run-state.js";
import { ModelFailover, isModelUnavailable } from "./failover.js";

export const MODEL_ROUTING_LABEL = "lark.modelRouting";
interface Route extends ModelScenarioExecutionParameters {
  provider?: string | null;
  model?: string | null;
  modelScenarioId?: string | null;
  thinkingOptionId?: string | null;
  modeId?: string | null;
  cwd: string;
}
interface Run {
  pending: Array<() => void>;
  toolUsed: boolean;
  unsubscribe: () => void;
}
function terminal(event: AgentManagerEvent) {
  return (
    (event.type === "agent_state" && ["error", "idle", "closed"].includes(event.agent.lifecycle)) ||
    (event.type === "agent_stream" &&
      ["turn_failed", "turn_completed", "turn_canceled"].includes(event.event.type))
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
      probe?: (candidate: ModelCandidate, cwd: string, signal: AbortSignal) => Promise<void>;
      probeIntervalMs?: number;
      probeTimeoutMs?: number;
    } = {},
  ) {
    this.refreshTarget = options.refreshTarget;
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
          const run = id ? this.runs.get(id) : undefined;
          if (
            run &&
            event.type === "agent_stream" &&
            event.event.type === "timeline" &&
            ["tool_call", "tool_result"].includes(event.event.item.type)
          )
            run.toolUsed = true;
          if (run && terminal(event)) {
            const snapshot =
              event.type === "agent_state" ? { ...event, agent: { ...event.agent } } : event;
            run.pending.push(() => {
              if (this.subscribers.has(record)) callback(snapshot);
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
  routeLabels(target: Route): Record<string, string> {
    if (!target.models?.length && !target.modelScenarioId) return {};
    return { [MODEL_ROUTING_LABEL]: JSON.stringify(target) };
  }
  private read(labels?: Record<string, string>): Route | null {
    const encoded = labels?.[MODEL_ROUTING_LABEL];
    if (!encoded) return null;
    const stored = JSON.parse(encoded) as Route;
    const updated = this.refreshTarget?.(labels!);
    const route = updated ? { ...stored, ...updated, cwd: stored.cwd } : stored;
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
      return this.health.execute(orderedModelCandidates(route), route.cwd, async (candidate) => {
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
        const result = await create(
          input.kind === "mcp"
            ? { ...input, provider: candidate.provider, config }
            : { ...input, config: { ...input.config, ...config, provider: candidate.provider } },
        );
        if (result.initialPromptError) throw result.initialPromptError;
        return result;
      });
    };
  }
  private async prepare(
    id: string,
    candidate: ModelCandidate,
    route: Route,
    prompt: AgentPromptInput,
  ): Promise<AgentPromptInput> {
    const agent = this.raw.getAgent(id);
    if (!agent) throw new Error(`Agent not found: ${id}`);
    const selected = modelCandidateTarget(route, candidate);
    const options = modelScenarioProviderOptions(selected);
    const thinking = selected.thinkingOptionId ?? null;
    if (agent.provider !== candidate.provider) {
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
    const run: Run = { pending: [], toolUsed: false, unsubscribe: () => {} };
    this.runs.set(id, run);
    const agent = this.raw.getAgent(id);
    if (agent)
      this.notify({
        type: "agent_state",
        agent: { ...agent, lifecycle: "running" } as ManagedAgent,
      });
    run.unsubscribe = this.raw.subscribe(
      (event) => {
        if (
          event.type === "agent_stream" &&
          event.agentId === id &&
          event.event.type === "timeline" &&
          ["tool_call", "tool_result"].includes(event.event.item.type)
        )
          run.toolUsed = true;
      },
      { agentId: id, replayState: false },
    );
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
    run.unsubscribe();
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
    for (const deliver of run.pending) deliver();
  }
  private async run(id: string, prompt: AgentPromptInput, options?: AgentPromptSubmissionOptions) {
    const route = this.read(this.raw.getAgent(id)?.labels);
    if (!route) return this.raw.runAgent(id, prompt, options);
    const run = this.begin(id);
    let failure: unknown;
    try {
      return await this.health.execute(
        orderedModelCandidates(route),
        route.cwd,
        async (candidate) => {
          run.pending = [];
          options?.startupSignal?.throwIfAborted();
          const nextPrompt = await this.prepare(id, candidate, route, prompt);
          options?.startupSignal?.throwIfAborted();
          try {
            return await this.raw.runAgent(id, nextPrompt, options);
          } catch (error) {
            if (run.toolUsed && isModelUnavailable(error))
              throw new Error(
                `Task has already executed tools; automatic replay stopped: ${error instanceof Error ? error.message : String(error)}`,
                { cause: error },
              );
            throw error;
          }
        },
        options?.startupSignal,
      );
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      this.finish(id, run, failure);
    }
  }
  private async *stream(
    id: string,
    prompt: AgentPromptInput,
    options?: AgentPromptSubmissionOptions,
    start?: ForegroundPromptStart,
  ): AsyncGenerator<AgentStreamEvent> {
    const route = this.read(this.raw.getAgent(id)?.labels);
    if (!route) {
      yield* this.raw.streamAgent(id, prompt, options, start);
      return;
    }
    const run = this.begin(id);
    let failure: unknown;
    let lastStart: RoutingPromptStart | undefined;
    try {
      options?.startupSignal?.throwIfAborted();
      const candidates = this.health.candidates(orderedModelCandidates(route), route.cwd);
      if (!candidates.length)
        await this.health.execute(orderedModelCandidates(route), route.cwd, async () => {});
      for (const candidate of candidates) {
        run.pending = [];
        options?.startupSignal?.throwIfAborted();
        lastStart = start ? new RoutingPromptStart(id, start) : undefined;
        try {
          const nextPrompt = await this.prepare(id, candidate, route, prompt);
          options?.startupSignal?.throwIfAborted();
          yield* this.streamAttempt(id, nextPrompt, run, options, lastStart);
          return;
        } catch (error) {
          options?.startupSignal?.throwIfAborted();
          if (run.toolUsed || !this.health.fail(candidate, route.cwd, error)) throw error;
        }
      }
      throw this.health.failureError(orderedModelCandidates(route), route.cwd);
    } catch (error) {
      failure = error;
      lastStart?.finalFailure();
      throw error;
    } finally {
      this.finish(id, run, failure);
    }
  }
  private async *streamAttempt(
    id: string,
    prompt: AgentPromptInput,
    run: Run,
    options?: AgentPromptSubmissionOptions,
    start?: ForegroundPromptStart,
  ): AsyncGenerator<AgentStreamEvent> {
    let failure: Extract<AgentStreamEvent, { type: "turn_failed" }> | undefined;
    for await (const event of this.raw.streamAgent(id, prompt, options, start)) {
      if (event.type === "turn_failed") failure = event;
      else {
        if (event.type === "timeline" && ["tool_call", "tool_result"].includes(event.item.type))
          run.toolUsed = true;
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
