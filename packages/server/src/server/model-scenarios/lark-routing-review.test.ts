import { describe, expect, it, vi } from "vitest";
import type { AgentManager } from "../agent/agent-manager.js";
import { LarkModelRouting, MODEL_ROUTING_LABEL } from "./lark-routing.js";

describe("LarkModelRouting model review", () => {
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
