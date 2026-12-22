import { describe, expect, it, vi } from "vitest";
import type { AgentManager } from "../agent/agent-manager.js";
import { LarkModelRouting, MODEL_ROUTING_LABEL } from "./lark-routing.js";

function reviewFixture(options: {
  provider?: string;
  mainProvider?: string;
  mainModel?: string;
  review: Record<string, unknown>;
}) {
  const mainProvider = options.mainProvider ?? "deepseek";
  const mainModel = options.mainModel ?? "deepseek-v4";
  const mainAgent = {
    id: "agent-1",
    provider: mainProvider,
    cwd: "/p",
    config: { model: mainModel, providerOptions: {} },
    labels: {
      [MODEL_ROUTING_LABEL]: JSON.stringify({
        provider: mainProvider,
        model: mainModel,
        cwd: "/p",
        review: options.review,
      }),
    },
    lifecycle: "idle",
    internal: false,
  };
  const reviewerAgent = {
    id: "reviewer-1",
    provider: options.provider ?? "openai",
    cwd: "/p",
    config: { model: "gpt-5", providerOptions: {} },
    labels: {},
    lifecycle: "idle",
    internal: true,
  };
  const appendTimelineItem = vi.fn(async () => ({ seq: 2, epoch: "e", retirementCount: 0 }));
  const runAgent = vi.fn(async (id: string) => {
    if (id === "reviewer-1" || runAgent.mock.calls.length > 1) {
      return {
        sessionId: "review-session",
        finalText: JSON.stringify({
          passed: true,
          summary: "ok",
          suggestions: "",
          finalAnswer: "审核后的最终答案",
        }),
        timeline: [],
        canceled: false,
      };
    }
    return {
      sessionId: "main-session",
      finalText: "原模型答案",
      timeline: [{ type: "assistant_message", text: "原模型答案" }],
      canceled: false,
    };
  });
  const findAgent = (id: string) => {
    if (id === "reviewer-1") return reviewerAgent;
    if (id === "agent-1") return mainAgent;
    return undefined;
  };
  const raw = {
    getAgent: vi.fn(findAgent),
    createAgent: vi.fn(async () => reviewerAgent),
    runAgent,
    closeAgent: vi.fn(async () => undefined),
    deleteAgentState: vi.fn(async () => undefined),
    appendTimelineItem,
    subscribe: vi.fn(() => () => undefined),
    hasInFlightRun: vi.fn(() => false),
    switchAgentProvider: vi.fn(),
    setAgentModel: vi.fn(async () => undefined),
    setAgentThinkingOption: vi.fn(async () => null),
    setAgentOptions: vi.fn(async () => undefined),
  };
  return { raw, mainAgent, reviewerAgent, runAgent, appendTimelineItem };
}

describe("LarkModelRouting model review", () => {
  it("runs mode 0 with the main model in a separate reviewer session", async () => {
    const f = reviewFixture({ review: { enabled: true, mode: 0, maxRounds: 1 } });
    const routing = new LarkModelRouting(f.raw as unknown as AgentManager, () => []);
    try {
      const result = await routing.manager.runAgent("agent-1", "帮我分析数据");
      expect(result.finalText).toBe("审核后的最终答案");
      expect(f.raw.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({ provider: "deepseek", model: "deepseek-v4", internal: true }),
        undefined,
        expect.objectContaining({ workspaceId: undefined }),
      );
    } finally {
      routing.stop();
    }
  });

  it("runs mode 1 in the main session by switching and restoring the reviewer model", async () => {
    const f = reviewFixture({
      provider: "deepseek",
      review: {
        enabled: true,
        mode: 1,
        provider: "deepseek",
        model: "deepseek-review",
        maxRounds: 1,
      },
    });
    const routing = new LarkModelRouting(f.raw as unknown as AgentManager, () => []);
    try {
      const result = await routing.manager.runAgent("agent-1", "帮我分析数据");
      expect(result.finalText).toBe("审核后的最终答案");
      expect(f.raw.createAgent).not.toHaveBeenCalled();
      expect(f.raw.setAgentModel).toHaveBeenNthCalledWith(1, "agent-1", "deepseek-review", {
        expectedProvider: "deepseek",
      });
      expect(f.raw.setAgentModel).toHaveBeenNthCalledWith(2, "agent-1", "deepseek-v4", {
        expectedProvider: "deepseek",
      });
      expect(f.runAgent).toHaveBeenCalledTimes(2);
      expect(f.runAgent.mock.calls[1]?.[0]).toBe("agent-1");
      expect(String(f.runAgent.mock.calls[1]?.[1])).toContain("审核");
    } finally {
      routing.stop();
    }
  });

  it("runs the configured reviewer after the routed run and returns its final answer", async () => {
    const mainAgent = {
      id: "agent-1",
      provider: "deepseek",
      cwd: "/p",
      config: { model: "deepseek-v4", providerOptions: {} },
      labels: {
        [MODEL_ROUTING_LABEL]: JSON.stringify({
          provider: "deepseek",
          model: "deepseek-v4",
          cwd: "/p",
          review: { provider: "openai", model: "gpt-5", maxRounds: 1 },
        }),
      },
      lifecycle: "idle",
      internal: false,
    };
    const reviewerAgent = {
      id: "reviewer-1",
      provider: "openai",
      cwd: "/p",
      config: { model: "gpt-5", providerOptions: {} },
      labels: {},
      lifecycle: "idle",
      internal: true,
    };
    const appendTimelineItem = vi.fn(async () => ({ seq: 2, epoch: "e", retirementCount: 0 }));
    const runAgent = vi.fn(async (id: string) => {
      if (id === "reviewer-1") {
        return {
          sessionId: "reviewer-session",
          finalText: JSON.stringify({
            passed: true,
            summary: "ok",
            suggestions: "",
            finalAnswer: "审核后的最终答案",
          }),
          timeline: [],
          canceled: false,
        };
      }
      return {
        sessionId: "main-session",
        finalText: "原模型答案",
        timeline: [{ type: "assistant_message", text: "原模型答案" }],
        canceled: false,
      };
    });
    const findAgent = (id: string) => {
      if (id === "reviewer-1") return reviewerAgent;
      if (id === "agent-1") return mainAgent;
      return undefined;
    };
    const raw = {
      getAgent: vi.fn(findAgent),
      createAgent: vi.fn(async () => reviewerAgent),
      runAgent,
      closeAgent: vi.fn(async () => undefined),
      deleteAgentState: vi.fn(async () => undefined),
      appendTimelineItem,
      subscribe: vi.fn(() => () => undefined),
      hasInFlightRun: vi.fn(() => false),
      switchAgentProvider: vi.fn(),
      setAgentModel: vi.fn(),
      setAgentThinkingOption: vi.fn(),
      setAgentOptions: vi.fn(),
    };
    const routing = new LarkModelRouting(raw as unknown as AgentManager, () => []);
    try {
      const result = await routing.manager.runAgent("agent-1", "帮我分析数据");
      expect(result.finalText).toBe("审核后的最终答案");
      expect(raw.createAgent).toHaveBeenCalledWith(
        expect.objectContaining({
          provider: "openai",
          model: "gpt-5",
          internal: true,
          systemPrompt: expect.stringContaining("审核模型"),
        }),
        undefined,
        expect.objectContaining({ workspaceId: undefined }),
      );
      expect(runAgent).toHaveBeenCalledTimes(2);
      expect(appendTimelineItem).toHaveBeenCalledWith("agent-1", {
        type: "assistant_message",
        text: "审核后的最终答案",
      });
    } finally {
      routing.stop();
    }
  });
});
