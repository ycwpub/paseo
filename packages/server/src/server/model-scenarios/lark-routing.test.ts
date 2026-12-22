import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AgentManager,
  AgentManagerEvent,
  AgentPromptSubmissionOptions,
  AgentSubscriber,
  ArkOverloadRetryOutcome,
} from "../agent/agent-manager.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import {
  LarkModelRouting,
  MODEL_FAILOVER_CONTINUATION_PROMPT,
  MODEL_ROUTING_LABEL,
  inferModelScenarioRoute,
} from "./lark-routing.js";

it("uses 继续 as the failover continuation prompt", () => {
  expect(MODEL_FAILOVER_CONTINUATION_PROMPT).toBe("继续");
});
// Multi-model failover is constrained to one provider, so the shared fixture
// uses two models on provider "a".
const models = [
  { provider: "a", model: "high", priority: 10 },
  { provider: "a", model: "low", priority: 100 },
];
function fixture(
  routingOptions: {
    modelConcurrencyLockWaitMs?: number;
    modelConcurrencyLockRetryIntervalMs?: number;
    resolveModelLockMaxWaitMs?: () => number | undefined;
  } = {},
) {
  const listeners = new Set<AgentSubscriber>();
  const agent = {
    id: "same-id",
    provider: "a",
    cwd: "/p",
    config: { model: "high", providerOptions: {} },
    labels: { [MODEL_ROUTING_LABEL]: JSON.stringify({ models, cwd: "/p" }) },
    lifecycle: "idle",
  };
  const emit = (event: AgentManagerEvent) => listeners.forEach((listener) => listener(event));
  const manager = {
    getAgent: vi.fn(() => agent),
    subscribe: vi.fn((callback: AgentSubscriber) => {
      listeners.add(callback);
      return () => listeners.delete(callback);
    }),
    switchAgentProvider: vi.fn(async (_id, input) => {
      agent.provider = input.toProvider;
      agent.config.model = input.model;
      return { agent, handoffPrompt: input.prompt };
    }),
    setAgentModel: vi.fn(async (_id, model) => {
      agent.config.model = model;
    }),
    setAgentThinkingOption: vi.fn(),
    setAgentOptions: vi.fn(),
    hasInFlightRun: vi.fn(() => false),
    runAgent: vi.fn(async () => {
      if (agent.config.model === "high") {
        emit({ type: "agent_state", agent: { ...agent, lifecycle: "error" } } as AgentManagerEvent);
        emit({
          type: "agent_stream",
          agentId: agent.id,
          event: { type: "turn_failed", provider: "a", error: "503 unavailable" },
        });
        throw new Error("503 unavailable");
      }
      emit({ type: "agent_state", agent: { ...agent, lifecycle: "idle" } } as AgentManagerEvent);
      return { finalText: "answer", canceled: false };
    }),
  };
  const create = vi.fn(async (input) => {
    if (input.config?.model === "high") throw new Error("503 unavailable");
    agent.provider = input.provider;
    agent.config.model = input.config?.model ?? input.model;
    return { snapshot: agent, initialPromptError: null };
  });
  const routing = new LarkModelRouting(manager as unknown as AgentManager, () => [], {
    probe: async () => {},
    ...routingOptions,
  });
  return { agent, manager, create, routing, emit };
}
afterEach(() => vi.useRealTimers());
function waitForProbeAbort(signal: AbortSignal) {
  return new Promise<void>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
  );
}
describe("Lark model routing adapter", () => {
  it.each(["run", "stream"] as const)(
    "%s switches models and continues existing context after tools without replaying the request",
    async (kind) => {
      const { agent, manager, routing, emit } = fixture();
      const prompt = [{ type: "text" as const, text: "Append one payment record" }];
      const submissions: unknown[] = [];
      const submissionOptions: unknown[] = [];
      let payments = 0;
      const attempt = (input: unknown, options: unknown) => {
        submissions.push(input);
        submissionOptions.push(options);
        if (input === prompt) payments++;
        if (agent.config.model === "high") {
          emit({
            type: "agent_stream",
            agentId: agent.id,
            event: {
              type: "timeline",
              item: { type: "tool_result", callId: "payment", toolName: "write", output: "saved" },
            },
          } as AgentManagerEvent);
          throw new Error("503 service unavailable");
        }
      };
      manager.runAgent.mockImplementation(async (_id, input, options) => {
        attempt(input, options);
        return { finalText: "saved once", canceled: false };
      });
      Object.assign(manager, {
        streamAgent: vi.fn(async function* (_id, input, options) {
          attempt(input, options);
          yield { type: "turn_completed", provider: "a" };
        }),
      });
      const options = {
        clientMessageId: "original-message",
        uploadedImages: [],
        resumeFrom: { provider: "a", sessionId: "original-session" },
        startupSignal: new AbortController().signal,
        outputSchema: { type: "object" },
        originalSession: {
          persistence: { sessionId: "original-session" },
        } as unknown as AgentPromptSubmissionOptions["originalSession"],
      };
      try {
        if (kind === "run")
          await expect(routing.manager.runAgent(agent.id, prompt, options)).resolves.toMatchObject({
            finalText: "saved once",
          });
        else
          for await (const _event of routing.manager.streamAgent(agent.id, prompt, options)) {
            /* consume */
          }
        expect(payments).toBe(1);
        expect(submissions).toHaveLength(2);
        expect(submissions[0]).toBe(prompt);
        expect(submissions[1]).toBe(MODEL_FAILOVER_CONTINUATION_PROMPT);
        expect(submissions[1]).not.toEqual(expect.stringContaining("Append one payment record"));
        expect(submissionOptions[0]).toEqual({
          ...options,
          modelConcurrencyLockWaitMs: 60_000,
        });
        expect(submissionOptions[1]).toEqual({
          startupSignal: options.startupSignal,
          outputSchema: options.outputSchema,
          modelConcurrencyLockWaitMs: 60_000,
        });
        expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
        expect(manager.switchAgentProvider).not.toHaveBeenCalled();
        expect(agent.id).toBe("same-id");
      } finally {
        routing.stop();
      }
    },
  );

  it.each(["run", "stream"] as const)(
    "%s switches to the next model when the previous model's task lock wait times out and keeps the original prompt",
    async (kind) => {
      const { agent, manager, routing } = fixture();
      const prompts: unknown[] = [];
      const submissionOptions: Array<AgentPromptSubmissionOptions | undefined> = [];
      const lockTimeout = new Error('Timed out waiting for model concurrency lock "model:ark:ep"');
      manager.runAgent.mockImplementation(async (_id, prompt, options) => {
        prompts.push(prompt);
        submissionOptions.push(options);
        if (agent.config.model === "high") throw lockTimeout;
        return { finalText: "answer", canceled: false };
      });
      Object.assign(manager, {
        streamAgent: vi.fn(async function* (_id, prompt, options) {
          prompts.push(prompt);
          submissionOptions.push(options);
          if (agent.config.model === "high") throw lockTimeout;
          yield { type: "turn_completed", provider: "a" };
        }),
      });
      try {
        if (kind === "run") await routing.manager.runAgent(agent.id, "original request");
        else
          for await (const _event of routing.manager.streamAgent(agent.id, "original request")) {
            /* consume */
          }
        expect(agent.config.model).toBe("low");
        expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
        expect(prompts).toEqual(["original request", "original request"]);
        expect(submissionOptions).toHaveLength(2);
        expect(submissionOptions[0]?.modelConcurrencyLockWaitMs).toBe(60_000);
        expect(submissionOptions[1]?.modelConcurrencyLockWaitMs).toBe(60_000);
      } finally {
        routing.stop();
      }
    },
  );

  it("retries all models every 60s when locks are busy and succeeds on a later round with the original prompt", async () => {
    vi.useFakeTimers();
    const { agent, manager, routing } = fixture({ resolveModelLockMaxWaitMs: () => 180_000 });
    const prompts: unknown[] = [];
    const attempts: string[] = [];
    const lockTimeout = new Error('Timed out waiting for model concurrency lock "model:ark:ep"');
    manager.runAgent.mockImplementation(async (_id, prompt) => {
      attempts.push(agent.config.model);
      prompts.push(prompt);
      if (attempts.length < 4) throw lockTimeout;
      return { finalText: "answer", canceled: false };
    });
    try {
      const pending = routing.manager.runAgent(agent.id, "original request");
      const assertion = expect(pending).resolves.toMatchObject({ finalText: "answer" });
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toEqual(["high", "low"]);
      await vi.advanceTimersByTimeAsync(60_000);
      await assertion;
      expect(attempts).toEqual(["high", "low", "high", "low"]);
      expect(prompts).toEqual([
        "original request",
        "original request",
        "original request",
        "original request",
      ]);
      expect(agent.config.model).toBe("low");
    } finally {
      routing.stop();
    }
  });

  it.each(["run", "stream"] as const)(
    "%s retries multi-model locks past five rounds until a candidate succeeds before the deadline",
    async (kind) => {
      vi.useFakeTimers();
      const { agent, manager, routing } = fixture({
        resolveModelLockMaxWaitMs: () => 600_000,
      });
      const attempts: string[] = [];
      const lockTimeout = new Error('Timed out waiting for model concurrency lock "model:ark:ep"');
      manager.runAgent.mockImplementation(async () => {
        attempts.push(agent.config.model);
        if (attempts.length < 12) throw lockTimeout;
        return { finalText: "answer", canceled: false };
      });
      Object.assign(manager, {
        streamAgent: vi.fn(async function* () {
          attempts.push(agent.config.model);
          if (attempts.length < 12) throw lockTimeout;
          yield { type: "turn_completed", provider: "a" };
        }),
      });
      try {
        const execute = async () => {
          if (kind === "run") return routing.manager.runAgent(agent.id, "request");
          for await (const _event of routing.manager.streamAgent(agent.id, "request")) {
            /* consume */
          }
          return undefined;
        };
        const pending = execute();
        const assertion =
          kind === "run"
            ? expect(pending).resolves.toMatchObject({ finalText: "answer" })
            : expect(pending).resolves.toBeUndefined();
        await vi.advanceTimersByTimeAsync(0);
        expect(attempts).toEqual(["high", "low"]);
        for (let round = 2; round <= 6; round += 1) {
          await vi.advanceTimersByTimeAsync(60_000);
          expect(attempts).toHaveLength(round * 2);
        }
        await assertion;
        expect(attempts).toHaveLength(12);
      } finally {
        routing.stop();
      }
    },
  );

  it("skips each model after its max wait and fails without further retries when all models are skipped", async () => {
    vi.useFakeTimers();
    const { agent, manager, routing } = fixture({ resolveModelLockMaxWaitMs: () => 90_000 });
    const attempts: string[] = [];
    const lockTimeout = new Error('Timed out waiting for model concurrency lock "model:ark:ep"');
    manager.runAgent.mockImplementation(async () => {
      attempts.push(agent.config.model);
      throw lockTimeout;
    });
    try {
      const pending = routing.manager.runAgent(agent.id, "request");
      const assertion = expect(pending).rejects.toThrow(
        /所有候选模型不可用.*Timed out waiting for model concurrency lock/s,
      );
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toEqual(["high", "low"]);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(attempts).toEqual(["high", "low", "high", "low"]);
      await vi.advanceTimersByTimeAsync(60_000);
      await assertion;
      expect(attempts).toEqual(["high", "low", "high", "low"]);
      await vi.advanceTimersByTimeAsync(600_000);
      expect(attempts).toHaveLength(4);
      expect(routing.health.select(models, "/p")?.model).toBe("high");
    } finally {
      routing.stop();
    }
  });

  it("retries all models for stream execution and yields the answer after a retry round", async () => {
    vi.useFakeTimers();
    const { agent, manager, routing } = fixture({ resolveModelLockMaxWaitMs: () => 180_000 });
    const attempts: string[] = [];
    const lockTimeout = new Error('Timed out waiting for model concurrency lock "model:ark:ep"');
    Object.assign(manager, {
      streamAgent: vi.fn(async function* () {
        attempts.push(agent.config.model);
        if (attempts.length < 4) throw lockTimeout;
        yield { type: "turn_completed", provider: "a" };
      }),
    });
    try {
      const events: AgentManagerEvent[] = [];
      const consume = async () => {
        for await (const event of routing.manager.streamAgent(agent.id, "request")) {
          events.push(event);
        }
      };
      const pending = consume();
      const assertion = expect(pending).resolves.toBeUndefined();
      await vi.advanceTimersByTimeAsync(0);
      expect(attempts).toEqual(["high", "low"]);
      await vi.advanceTimersByTimeAsync(60_000);
      await assertion;
      expect(attempts).toEqual(["high", "low", "high", "low"]);
      expect(events.some((event) => event.type === "turn_completed")).toBe(true);
    } finally {
      routing.stop();
    }
  });

  it.each(["run", "stream"] as const)(
    "%s keeps the configured lock wait and does not cache a lock timeout for a single-model route",
    async (kind) => {
      const { agent, manager, routing } = fixture();
      agent.labels[MODEL_ROUTING_LABEL] = JSON.stringify({
        cwd: "/p",
        models: [{ provider: "a", model: "high", priority: 100 }],
      });
      const lockTimeout = new Error('Timed out waiting for model concurrency lock "model:ark:ep"');
      const submissionOptions: Array<AgentPromptSubmissionOptions | undefined> = [];
      manager.runAgent.mockImplementation(async (_id, _prompt, options) => {
        submissionOptions.push(options);
        throw lockTimeout;
      });
      Object.assign(manager, {
        streamAgent: vi.fn(async function* (_id, _prompt, options) {
          submissionOptions.push(options);
          throw lockTimeout;
          yield;
        }),
      });
      const options: AgentPromptSubmissionOptions = {
        startupSignal: new AbortController().signal,
      };
      const execute = async () => {
        if (kind === "run") await routing.manager.runAgent(agent.id, "request", options);
        else
          for await (const _event of routing.manager.streamAgent(agent.id, "request", options)) {
            /* consume */
          }
      };
      try {
        await expect(execute()).rejects.toThrow(/Timed out waiting for model concurrency lock/);
        await expect(execute()).rejects.toThrow(/Timed out waiting for model concurrency lock/);
        expect(submissionOptions).toHaveLength(2);
        expect(submissionOptions[0]?.modelConcurrencyLockWaitMs).toBeUndefined();
        expect(submissionOptions[1]?.modelConcurrencyLockWaitMs).toBeUndefined();
      } finally {
        routing.stop();
      }
    },
  );

  it.each(["run", "stream"] as const)(
    "%s never replays the original input across multiple fallback models",
    async (kind) => {
      const { agent, manager, routing } = fixture();
      agent.labels[MODEL_ROUTING_LABEL] = JSON.stringify({
        cwd: "/p",
        models: [...models, { provider: "a", model: "last", priority: 200 }],
      });
      const prompts: unknown[] = [];
      const attempt = (prompt: unknown) => {
        prompts.push(prompt);
        if (agent.config.model !== "last") throw new Error("503 service unavailable");
      };
      manager.runAgent.mockImplementation(async (_id, prompt) => {
        attempt(prompt);
        return { finalText: "done", canceled: false };
      });
      Object.assign(manager, {
        streamAgent: vi.fn(async function* (_id, prompt) {
          attempt(prompt);
          yield { type: "turn_completed", provider: "a" };
        }),
      });
      try {
        if (kind === "run") await routing.manager.runAgent(agent.id, "original request");
        else
          for await (const _event of routing.manager.streamAgent(agent.id, "original request")) {
            /* consume */
          }
        expect(prompts).toHaveLength(3);
        expect(prompts[0]).toBe("original request");
        expect(prompts[1]).toEqual(expect.stringContaining("继续"));
        expect(prompts[2]).toBe(prompts[1]);
        expect(manager.switchAgentProvider).not.toHaveBeenCalled();
      } finally {
        routing.stop();
      }
    },
  );

  it.each(["run", "stream"] as const)(
    "%s stops continuation when cancellation or a Provider change invalidates the task",
    async (kind) => {
      for (const invalidate of ["abort", "provider"] as const) {
        const { agent, manager, routing } = fixture();
        const controller = new AbortController();
        const attempt = () => {
          if (invalidate === "abort") controller.abort(new Error("Task canceled"));
          else agent.provider = "different-provider";
          throw new Error("503 service unavailable");
        };
        manager.runAgent.mockImplementation(async () => attempt());
        const streamAgent = vi.fn(async function* () {
          attempt();
          yield;
        });
        Object.assign(manager, { streamAgent });
        try {
          const execute = async () => {
            const options = { startupSignal: controller.signal };
            if (kind === "run") await routing.manager.runAgent(agent.id, "original", options);
            else
              for await (const _event of routing.manager.streamAgent(
                agent.id,
                "original",
                options,
              )) {
                /* consume */
              }
          };
          await expect(execute()).rejects.toThrow(
            invalidate === "abort" ? "Task canceled" : "Provider changed",
          );
          expect(kind === "run" ? manager.runAgent : streamAgent).toHaveBeenCalledTimes(1);
          expect(manager.switchAgentProvider).not.toHaveBeenCalled();
        } finally {
          routing.stop();
        }
      }
    },
  );

  it("continues on the created Agent when its initial prompt fails instead of recreating it", async () => {
    const { agent, manager, create, routing } = fixture();
    create.mockImplementation(async () => ({
      snapshot: agent,
      liveSnapshot: agent,
      initialPromptStarted: true,
      initialPromptError: new Error("503 service unavailable"),
    }));
    try {
      const result = await routing.wrapCreate(create as unknown as BoundCreateAgentCommand)({
        kind: "mcp",
        provider: "a",
        title: "task",
        cwd: "/p",
        initialPrompt: "Append one payment record",
        config: { model: "high" },
        labels: agent.labels,
        notifyOnFinish: false,
      });
      expect(result.initialPromptError).toBeNull();
      expect(create).toHaveBeenCalledTimes(1);
      expect(create.mock.calls[0]![0]).toMatchObject({ promptFailure: "return-error" });
      expect(manager.runAgent).toHaveBeenCalledTimes(1);
      expect(manager.runAgent.mock.calls[0]![1]).toEqual(expect.stringContaining("继续"));
      expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
      expect(manager.switchAgentProvider).not.toHaveBeenCalled();
    } finally {
      routing.stop();
    }
  });

  it("applies each fallback candidate's own parameters during selection and execution", async () => {
    const { agent, manager } = fixture();
    const scenarios = [
      {
        id: "saved",
        name: "已有场景",
        provider: "a",
        model: "current",
        thinkingOptionId: "high",
        speed: "fast",
        planMode: true,
      },
    ];
    const target = {
      provider: "a",
      model: "high",
      cwd: "/p",
      models: [
        {
          provider: "a",
          model: "high",
          priority: 10,
          thinkingOptionId: "low",
          speed: "default",
          planMode: false,
        },
        { provider: "a", model: "stale", priority: 100, modelScenarioId: "saved" },
      ],
    };
    agent.labels[MODEL_ROUTING_LABEL] = JSON.stringify(target);
    const routing = new LarkModelRouting(manager as unknown as AgentManager, () => scenarios, {
      probe: async () => {},
    });
    try {
      expect(routing.select(target)).toMatchObject({
        thinkingOptionId: "low",
        speed: "default",
        planMode: false,
      });
      await routing.manager.runAgent(agent.id, "request");
      expect(manager.setAgentThinkingOption).toHaveBeenCalledWith(agent.id, "low");
      // Same provider fallback only switches the model, never the provider.
      expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "current");
      expect(manager.setAgentThinkingOption).toHaveBeenLastCalledWith(agent.id, "high");
      expect(manager.setAgentOptions).toHaveBeenCalledWith(
        agent.id,
        expect.objectContaining({ fast_mode: true, plan_mode: true }),
      );
      expect(manager.switchAgentProvider).not.toHaveBeenCalled();
      scenarios[0]!.model = "renamed";
      expect(routing.select(target)).toMatchObject({
        provider: "a",
        model: "renamed",
        thinkingOptionId: "high",
      });
    } finally {
      routing.stop();
    }
  });
  it("applies fallback scene parameters when creating an Agent", async () => {
    const { create, manager } = fixture();
    const scenarios = [
      {
        id: "saved",
        name: "已有场景",
        provider: "a",
        model: "current",
        thinkingOptionId: "high",
        speed: "fast",
        planMode: true,
      },
    ];
    const routing = new LarkModelRouting(manager as unknown as AgentManager, () => scenarios, {
      probe: async () => {},
    });
    try {
      await routing.wrapCreate(create as unknown as BoundCreateAgentCommand)({
        kind: "mcp",
        provider: "a",
        title: "task",
        cwd: "/p",
        config: { model: "high", thinkingOptionId: "low" },
        notifyOnFinish: false,
        labels: {
          [MODEL_ROUTING_LABEL]: JSON.stringify({
            provider: "a",
            model: "high",
            cwd: "/p",
            models: [
              models[0],
              { provider: "a", model: "stale", priority: 100, modelScenarioId: "saved" },
            ],
          }),
        },
      });
      expect(create.mock.calls[1]![0]).toMatchObject({
        provider: "a",
        config: {
          model: "current",
          thinkingOptionId: "high",
          providerOptions: { fast_mode: true, plan_mode: true },
        },
      });
    } finally {
      routing.stop();
    }
  });
  it("retries on the same Agent ID and hides intermediate terminal events from Lark subscribers", async () => {
    const { agent, manager, routing } = fixture();
    const events: AgentManagerEvent[] = [];
    routing.manager.subscribe((event) => events.push(event));
    const result = await routing.manager.runAgent(agent.id, "request");
    expect(result.finalText).toBe("answer");
    expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
    expect(manager.switchAgentProvider).not.toHaveBeenCalled();
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ type: "agent_state", agent: { lifecycle: "idle" } });
    routing.stop();
  });
  it.each(["run", "stream"] as const)(
    "%s delivers one complete failure even when every model is already unavailable",
    async (kind) => {
      const { agent, manager, routing } = fixture();
      manager.runAgent.mockRejectedValue(new Error("503 service unavailable"));
      Object.assign(manager, {
        streamAgent: vi.fn(async function* () {
          throw new Error("503 service unavailable");
          yield;
        }),
      });
      const events: AgentManagerEvent[] = [];
      const other: AgentManagerEvent[] = [];
      routing.manager.subscribe((event) => events.push(event), { agentId: agent.id });
      routing.manager.subscribe((event) => other.push(event), { agentId: "other-id" });
      async function execute() {
        if (kind === "run") await routing.manager.runAgent(agent.id, "request");
        else
          for await (const _event of routing.manager.streamAgent(agent.id, "request")) {
            /* consume */
          }
      }
      try {
        await expect(execute()).rejects.toThrow(/a\/high.*a\/low/s);
        expect(events.filter((event) => event.type === "agent_stream")).toHaveLength(1);
        expect(events.at(-1)).toMatchObject({
          type: "agent_state",
          agent: { lifecycle: "error", lastError: expect.stringMatching(/a\/high.*a\/low/s) },
        });
        events.length = 0;
        await expect(execute()).rejects.toThrow(/a\/high.*a\/low/s);
        expect(events).toHaveLength(3);
        expect(events[0]).toMatchObject({ type: "agent_state", agent: { lifecycle: "running" } });
        expect(events.at(-1)).toMatchObject({ type: "agent_state", agent: { lifecycle: "error" } });
        expect(other).toHaveLength(0);
        expect(routing.manager.hasInFlightRun(agent.id)).toBe(false);
      } finally {
        routing.stop();
      }
    },
  );
  it("reports cached and new failures together and does not retry permission errors", async () => {
    const { agent, manager, routing } = fixture();
    routing.health.fail(models[0]!, "/p", new Error("429 overloaded"));
    manager.runAgent.mockRejectedValueOnce(new Error("503 unavailable"));
    await expect(routing.manager.runAgent(agent.id, "request")).rejects.toThrow(
      /a\/high: 429 overloaded.*a\/low: 503 unavailable/s,
    );
    expect(manager.runAgent).toHaveBeenCalledTimes(1);
    routing.stop();
    const next = fixture();
    next.manager.runAgent.mockRejectedValue(new Error("permission denied"));
    await expect(next.routing.manager.runAgent(next.agent.id, "request")).rejects.toThrow(
      "permission denied",
    );
    expect(next.manager.runAgent).toHaveBeenCalledTimes(1);
    expect(next.manager.switchAgentProvider).not.toHaveBeenCalled();
    next.routing.stop();
  });
  it("changes only the model for a fallback under the same provider", async () => {
    const { agent, manager, routing } = fixture();
    agent.labels[MODEL_ROUTING_LABEL] = JSON.stringify({
      models: [models[0], { provider: "a", model: "low", priority: 100 }],
      cwd: "/p",
    });
    manager.runAgent.mockImplementation(async () => {
      if (agent.config.model === "high") throw new Error("model not found");
      return { finalText: "answer", canceled: false };
    });
    await expect(routing.manager.runAgent(agent.id, "request")).resolves.toMatchObject({
      finalText: "answer",
    });
    expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
    expect(manager.switchAgentProvider).not.toHaveBeenCalled();
    routing.stop();
  });
  it("cancels and archives a real probe on timeout", async () => {
    vi.useFakeTimers();
    const { agent, manager } = fixture();
    const probeAgent = { ...agent, id: "probe-id" };
    const createAgent = vi.fn().mockResolvedValue(probeAgent);
    const cancelAgentRun = vi.fn().mockResolvedValue(undefined);
    const archiveAgent = vi.fn().mockResolvedValue(undefined);
    manager.runAgent.mockImplementation(async (_id, _prompt, options) => {
      await waitForProbeAbort(options!.startupSignal!);
      return { finalText: "", canceled: true };
    });
    Object.assign(manager, { createAgent, cancelAgentRun, archiveAgent });
    const routing = new LarkModelRouting(manager as unknown as AgentManager, () => [], {
      probeIntervalMs: 100,
      probeTimeoutMs: 50,
    });
    routing.health.fail(models[0]!, "/p", new Error("503 unavailable"));
    await vi.advanceTimersByTimeAsync(150);
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({ internal: true, provider: "a", model: "high", mcpServers: {} }),
      undefined,
      expect.objectContaining({ background: true, selectedMcpServerIds: [], selectedSkillIds: [] }),
    );
    expect(cancelAgentRun).toHaveBeenCalledWith("probe-id");
    expect(archiveAgent).toHaveBeenCalledWith("probe-id");
    routing.stop();
    expect(vi.getTimerCount()).toBe(0);
  });
  it("routes creation failures and respects cancellation before retry", async () => {
    const { create, routing } = fixture();
    const wrapped = routing.wrapCreate(create as unknown as BoundCreateAgentCommand);
    const result = await wrapped({
      kind: "mcp",
      provider: "a",
      title: "task",
      cwd: "/p",
      config: { model: "high" },
      labels: { [MODEL_ROUTING_LABEL]: JSON.stringify({ models, cwd: "/p" }) },
      notifyOnFinish: false,
    });
    expect(result.snapshot.provider).toBe("a");
    expect(result.snapshot.config.model).toBe("low");
    expect(create).toHaveBeenCalledTimes(2);
    await expect(
      routing.manager.runAgent("same-id", "request", {
        startupSignal: AbortSignal.abort(new Error("Aborted")),
      }),
    ).rejects.toThrow("Aborted");
    routing.stop();
  });
  it("uses updated scene candidates on the next execution", async () => {
    const { agent, manager } = fixture();
    agent.labels[MODEL_ROUTING_LABEL] = JSON.stringify({ modelScenarioId: "scene", cwd: "/p" });
    const scenarios = [
      {
        id: "scene",
        name: "scene",
        provider: "b",
        model: "new",
        thinkingOptionId: null,
        models: [{ provider: "b", model: "new", priority: 500 }],
      },
    ];
    const routing = new LarkModelRouting(manager as unknown as AgentManager, () => scenarios, {
      probe: async () => {},
    });
    await routing.manager.runAgent(agent.id, "request");
    expect(manager.switchAgentProvider).toHaveBeenCalledWith(
      agent.id,
      expect.objectContaining({ toProvider: "b", model: "new" }),
    );
    routing.stop();
  });

  it("infers failover routes for ordinary agents matching a scenario primary", async () => {
    const scenarios = [
      {
        id: "scene",
        name: "默认",
        provider: "a",
        model: "high",
        thinkingOptionId: null,
        models,
      },
    ];
    const { agent, manager, routing } = fixture();
    delete agent.labels[MODEL_ROUTING_LABEL];
    const inferred = new LarkModelRouting(manager as unknown as AgentManager, () => scenarios, {
      inferRoute: (candidate) => inferModelScenarioRoute(candidate, scenarios),
      probe: async () => {},
    });
    const result = await inferred.manager.runAgent(agent.id, "request");
    expect(result.finalText).toBe("answer");
    expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
    expect(
      inferModelScenarioRoute(
        { provider: "a", cwd: "/p", config: { model: "high", providerOptions: {} } },
        scenarios,
      ),
    ).toMatchObject({ cwd: "/p", provider: "a", model: "high" });
    expect(
      inferModelScenarioRoute(
        { provider: "a", cwd: "/p", config: { model: "other", providerOptions: {} } },
        scenarios,
      ),
    ).toBeNull();
    expect(
      inferModelScenarioRoute(
        {
          provider: "a",
          cwd: "/p",
          labels: { forkSourceScheduleId: "sched-1", forkSourceTaskType: "schedule" },
          config: { model: "high", providerOptions: {} },
        },
        scenarios,
      ),
    ).toBeNull();
    expect(
      inferModelScenarioRoute(
        {
          provider: "a",
          cwd: "/p",
          labels: { "paseo.schedule-id": "sched-1" },
          config: { model: "high", providerOptions: {} },
        },
        scenarios,
      ),
    ).toBeNull();
    inferred.stop();
    routing.stop();
  });

  it.each(["run", "stream"] as const)(
    "%s keeps a forked schedule agent without routing label on its configured model when its lock times out",
    async (kind) => {
      const scenarios = [
        {
          id: "default",
          name: "默认",
          provider: "a",
          model: "high",
          thinkingOptionId: null,
          models,
        },
      ];
      const { agent, manager } = fixture();
      delete agent.labels[MODEL_ROUTING_LABEL];
      agent.labels.forkSourceScheduleId = "sched-1";
      const lockTimeout = new Error(
        'Timed out waiting for model concurrency lock "turn:model:high"',
      );
      manager.runAgent.mockRejectedValue(lockTimeout);
      Object.assign(manager, {
        streamAgent: vi.fn(() => ({
          [Symbol.asyncIterator]: () => ({
            next: () => Promise.reject(lockTimeout),
          }),
        })),
      });
      const inferred = new LarkModelRouting(manager as unknown as AgentManager, () => scenarios, {
        inferRoute: (candidate) => inferModelScenarioRoute(candidate, scenarios),
        probe: async () => {},
      });
      try {
        if (kind === "run") {
          await expect(inferred.manager.runAgent(agent.id, "request")).rejects.toThrow(
            /Timed out waiting for model concurrency lock/,
          );
          expect(manager.runAgent).toHaveBeenCalledTimes(1);
        } else {
          const consume = async () => {
            for await (const _event of inferred.manager.streamAgent(agent.id, "request")) {
              /* consume */
            }
          };
          await expect(consume()).rejects.toThrow(/Timed out waiting for model concurrency lock/);
          expect(manager.streamAgent).toHaveBeenCalledTimes(1);
        }
        expect(manager.setAgentModel).not.toHaveBeenCalled();
        expect(manager.switchAgentProvider).not.toHaveBeenCalled();
      } finally {
        inferred.stop();
      }
    },
  );

  function deferredChain() {
    let resolve!: (outcome: ArkOverloadRetryOutcome) => void;
    const promise = new Promise<ArkOverloadRetryOutcome>((resolver) => {
      resolve = resolver;
    });
    return { promise, resolve };
  }

  it("fails over a 3004 candidate to the next same-provider model instead of waiting", async () => {
    const { agent, manager, routing } = fixture();
    manager.getArkOverloadRetryChain = vi.fn(() => undefined);
    manager.runAgent.mockImplementation(async () => {
      if (agent.config.model === "high") throw new Error("当前模型访问量过大，请稍后重试 (3004)");
      return { finalText: "ok", canceled: false };
    });
    try {
      await expect(routing.manager.runAgent(agent.id, "request")).resolves.toMatchObject({
        finalText: "ok",
      });
      expect(manager.setAgentModel).toHaveBeenCalledWith(agent.id, "low");
      expect(manager.switchAgentProvider).not.toHaveBeenCalled();
      expect(manager.getArkOverloadRetryChain).not.toHaveBeenCalled();
    } finally {
      routing.stop();
    }
  });

  it("run keeps the task alive until the Ark chain completes and rebuilds the result", async () => {
    const { agent, manager, routing } = fixture();
    agent.persistence = { sessionId: "sess-1" };
    const chain = deferredChain();
    manager.getArkOverloadRetryChain = vi.fn(() => chain.promise);
    manager.getTimeline = vi.fn(async () => [{ type: "timeline" }]);
    manager.getLastAssistantMessage = vi.fn(async () => "继续后的答案");
    manager.runAgent.mockRejectedValue(new Error("当前模型访问量过大，请稍后重试 (3004)"));
    const resultPromise = routing.manager.runAgent(agent.id, "request");
    await vi.waitFor(() => expect(manager.getArkOverloadRetryChain).toHaveBeenCalledTimes(1));
    // The run must stay pending until the chain settles.
    const pendingState = await Promise.race([
      resultPromise.then(() => "settled" as const),
      Promise.resolve("pending" as const),
    ]);
    expect(pendingState).toBe("pending");
    chain.resolve({ status: "completed" });
    await expect(resultPromise).resolves.toMatchObject({
      sessionId: "sess-1",
      finalText: "继续后的答案",
      canceled: false,
    });
    expect(manager.getTimeline).toHaveBeenCalledWith(agent.id);
    expect(manager.getLastAssistantMessage).toHaveBeenCalledWith(agent.id);
    routing.stop();
  });

  it("run rejects with the terminal chain error when the Ark retries are exhausted", async () => {
    const { agent, manager, routing } = fixture();
    const chain = deferredChain();
    manager.getArkOverloadRetryChain = vi.fn(() => chain.promise);
    manager.runAgent.mockRejectedValue(new Error("exceeded retry limit, last status: 429"));
    const events: AgentManagerEvent[] = [];
    routing.manager.subscribe((event) => events.push(event), { agentId: agent.id });
    const resultPromise = routing.manager.runAgent(agent.id, "request");
    await vi.waitFor(() => expect(manager.getArkOverloadRetryChain).toHaveBeenCalledTimes(1));
    const terminal = new Error("Ark overload automatic continuation stopped");
    chain.resolve({ status: "failed", error: terminal });
    await expect(resultPromise).rejects.toThrow(terminal);
    expect(events.at(-1)).toMatchObject({
      type: "agent_state",
      agent: { lifecycle: "error", lastError: terminal.message },
    });
    routing.stop();
  });

  it("stream stays open through a completed Ark chain and ends without throwing", async () => {
    const { agent, manager, routing } = fixture();
    const chain = deferredChain();
    manager.getArkOverloadRetryChain = vi.fn(() => chain.promise);
    Object.assign(manager, {
      streamAgent: vi.fn(async function* () {
        throw new Error("当前模型访问量过大，请稍后重试 (3004)");
        yield;
      }),
    });
    const collected: AgentManagerEvent[] = [];
    const consuming = (async () => {
      for await (const event of routing.manager.streamAgent(agent.id, "request"))
        collected.push(event);
    })();
    await vi.waitFor(() => expect(manager.getArkOverloadRetryChain).toHaveBeenCalledTimes(1));
    chain.resolve({ status: "completed" });
    await expect(consuming).resolves.toBeUndefined();
    expect(collected).toEqual([]);
    routing.stop();
  });

  it("stream throws the terminal chain error after the Ark retries are exhausted", async () => {
    const { agent, manager, routing } = fixture();
    const chain = deferredChain();
    manager.getArkOverloadRetryChain = vi.fn(() => chain.promise);
    Object.assign(manager, {
      streamAgent: vi.fn(async function* () {
        throw new Error("当前模型访问量过大，请稍后重试 (3004)");
        yield;
      }),
    });
    const consuming = (async () => {
      for await (const _event of routing.manager.streamAgent(agent.id, "request")) {
        /* consume */
      }
    })();
    await vi.waitFor(() => expect(manager.getArkOverloadRetryChain).toHaveBeenCalledTimes(1));
    const terminal = new Error("Ark overload automatic continuation canceled");
    chain.resolve({ status: "failed", error: terminal });
    await expect(consuming).rejects.toThrow(terminal);
    routing.stop();
  });
});
