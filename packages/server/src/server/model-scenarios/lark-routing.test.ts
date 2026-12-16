import { afterEach, describe, expect, it, vi } from "vitest";
import type { AgentManager, AgentManagerEvent, AgentSubscriber } from "../agent/agent-manager.js";
import type { BoundCreateAgentCommand } from "../agent/create-agent/create.js";
import { LarkModelRouting, MODEL_ROUTING_LABEL } from "./lark-routing.js";

const models = [
  { provider: "a", model: "high", priority: 100 },
  { provider: "b", model: "low", priority: 10 },
];
function fixture() {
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
      if (agent.provider === "a") {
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
    if (input.provider === "a") throw new Error("503 unavailable");
    agent.provider = input.provider;
    agent.config.model = input.config.model;
    return { snapshot: agent, initialPromptError: null };
  });
  const routing = new LarkModelRouting(manager as unknown as AgentManager, () => [], {
    probe: async () => {},
  });
  return { agent, manager, create, routing };
}
afterEach(() => vi.useRealTimers());
function waitForProbeAbort(signal: AbortSignal) {
  return new Promise<void>((_, reject) =>
    signal.addEventListener("abort", () => reject(signal.reason), { once: true }),
  );
}
describe("Lark model routing adapter", () => {
  it("applies each fallback candidate's own parameters during selection and execution", async () => {
    const { agent, manager } = fixture();
    const scenarios = [
      {
        id: "saved",
        name: "已有场景",
        provider: "b",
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
          priority: 100,
          thinkingOptionId: "low",
          speed: "default",
          planMode: false,
        },
        { provider: "b", model: "stale", priority: 10, modelScenarioId: "saved" },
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
      expect(manager.switchAgentProvider).toHaveBeenCalledWith(
        agent.id,
        expect.objectContaining({
          toProvider: "b",
          model: "current",
          thinkingOptionId: "high",
          providerOptions: { fast_mode: true, plan_mode: true },
        }),
      );
      scenarios[0]!.model = "renamed";
      expect(routing.select(target)).toMatchObject({
        provider: "b",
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
        provider: "b",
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
              { provider: "b", model: "stale", priority: 10, modelScenarioId: "saved" },
            ],
          }),
        },
      });
      expect(create.mock.calls[1]![0]).toMatchObject({
        provider: "b",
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
    expect(manager.switchAgentProvider).toHaveBeenCalledWith(
      agent.id,
      expect.objectContaining({ toProvider: "b", model: "low" }),
    );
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
        await expect(execute()).rejects.toThrow(/a\/high.*b\/low/s);
        expect(events.filter((event) => event.type === "agent_stream")).toHaveLength(1);
        expect(events.at(-1)).toMatchObject({
          type: "agent_state",
          agent: { lifecycle: "error", lastError: expect.stringMatching(/a\/high.*b\/low/s) },
        });
        events.length = 0;
        await expect(execute()).rejects.toThrow(/a\/high.*b\/low/s);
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
      /a\/high: 429 overloaded.*b\/low: 503 unavailable/s,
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
      models: [models[0], { provider: "a", model: "low", priority: 10 }],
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
    expect(result.snapshot.provider).toBe("b");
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
});
