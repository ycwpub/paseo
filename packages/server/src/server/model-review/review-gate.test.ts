import { describe, expect, it, vi } from "vitest";
import type { AgentManager, AgentPromptSubmissionOptions } from "../agent/agent-manager.js";
import type {
  AgentPromptInput,
  AgentRunResult,
  AgentTimelineItem,
} from "../agent/agent-sdk-types.js";
import type { ModelReviewInput, ModelReviewVerdict } from "./reviewer.js";
import { buildModelReviewPrompt } from "./reviewer.js";
import { ModelReviewGate } from "./review-gate.js";
import type { ModelReviewConfig } from "@getpaseo/protocol/model-review";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";

const reviewConfig: ModelReviewConfig = { provider: "openai", model: "gpt-5", maxRounds: 2 };

function timelineItem(text: string): AgentTimelineItem {
  return { type: "assistant_message", text };
}

function runResult(finalText: string): AgentRunResult {
  return {
    sessionId: "session-1",
    finalText,
    timeline: [timelineItem(finalText)],
    canceled: false,
  };
}

function fixture(
  options: {
    agent?: Partial<{
      id: string;
      cwd: string;
      internal: boolean;
      labels: Record<string, string>;
      config: Record<string, unknown>;
    }>;
    runResults?: AgentRunResult[];
  } = {},
) {
  const agent = {
    id: "agent-1",
    cwd: "/workspace",
    provider: "deepseek",
    internal: options.agent?.internal ?? false,
    labels: options.agent?.labels ?? {},
    config: { model: "deepseek-v4", ...options.agent?.config },
    ...options.agent,
  };
  const runResults = [...(options.runResults ?? [])];
  const manager = {
    getAgent: vi.fn(() => agent),
    runAgent: vi.fn(async () => {
      const next = runResults.shift();
      if (!next) throw new Error("unexpected rework");
      return next;
    }),
    appendTimelineItem: vi.fn(async (_id: string, item: AgentTimelineItem) => ({ item })),
  };
  const logger = { warn: vi.fn(), info: vi.fn() };
  const scenarios: ModelScenario[] = [];
  const runReview = vi.fn(
    async (_input: ModelReviewInput): Promise<ModelReviewVerdict | null> => ({
      passed: true,
      summary: "",
      suggestions: "",
      finalAnswer: "",
    }),
  );
  const gate = new ModelReviewGate({
    manager: manager as unknown as AgentManager,
    scenarios: () => scenarios,
    logger,
    runReview,
  });
  return { agent, manager, logger, scenarios, runReview, gate };
}

describe("ModelReviewGate", () => {
  it("appends the reviewer final answer and replaces the run result", async () => {
    const f = fixture();
    f.runReview.mockResolvedValue({
      passed: true,
      summary: "ok",
      suggestions: "",
      finalAnswer: "整理后的最终答案",
    });
    const result = await f.gate.applyToRun({
      agentId: "agent-1",
      prompt: "帮我总结这份文档",
      result: runResult("草稿答案"),
      review: reviewConfig,
    });
    expect(result.finalText).toBe("整理后的最终答案");
    expect(result.timeline.at(-1)).toEqual(timelineItem("整理后的最终答案"));
    expect(f.manager.appendTimelineItem).toHaveBeenCalledWith(
      "agent-1",
      timelineItem("整理后的最终答案"),
    );
    expect(f.runReview.mock.calls[0]?.[0]).toMatchObject({
      taskPrompt: "帮我总结这份文档",
      currentResult: "草稿答案",
      round: 1,
      maxRounds: 2,
    });
  });

  it("sends review suggestions back to the original model and reviews again", async () => {
    const f = fixture({ runResults: [runResult("修正后的答案")] });
    const clearPending = vi.fn();
    f.runReview
      .mockResolvedValueOnce({
        passed: false,
        summary: "结论缺少数据支撑",
        suggestions: "补充 2026 年数据",
        finalAnswer: "",
      })
      .mockResolvedValueOnce({
        passed: true,
        summary: "",
        suggestions: "",
        finalAnswer: "最终答案",
      });
    const options = {
      clientMessageId: "msg-1",
      startupSignal: new AbortController().signal,
    } as AgentPromptSubmissionOptions;
    const result = await f.gate.applyToRun({
      agentId: "agent-1",
      prompt: "给出结论",
      result: runResult("初稿"),
      review: reviewConfig,
      options,
      clearPending,
    });
    expect(f.manager.runAgent).toHaveBeenCalledTimes(1);
    const [agentId, prompt, reworkOptions] = f.manager.runAgent.mock.calls[0] as unknown as [
      string,
      AgentPromptInput,
      AgentPromptSubmissionOptions,
    ];
    expect(agentId).toBe("agent-1");
    expect(String(prompt)).toContain("结论缺少数据支撑");
    expect(String(prompt)).toContain("补充 2026 年数据");
    expect(reworkOptions).not.toHaveProperty("clientMessageId");
    expect(reworkOptions.startupSignal).toBe(options.startupSignal);
    expect(clearPending).toHaveBeenCalledTimes(1);
    expect(f.runReview).toHaveBeenCalledTimes(2);
    expect(f.runReview.mock.calls[1]?.[0].history).toEqual([
      { round: 1, passed: false, summary: "结论缺少数据支撑", suggestions: "补充 2026 年数据" },
    ]);
    expect(f.runReview.mock.calls[1]?.[0].currentResult).toBe("修正后的答案");
    expect(result.finalText).toBe("最终答案");
  });

  it("stops after maxRounds and returns the latest result", async () => {
    const f = fixture({ runResults: [runResult("第二次结果")] });
    f.runReview.mockResolvedValue({
      passed: false,
      summary: "仍不正确",
      suggestions: "再改",
      finalAnswer: "",
    });
    const result = await f.gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("第一次结果"),
      review: { ...reviewConfig, maxRounds: 2 },
    });
    expect(f.runReview).toHaveBeenCalledTimes(2);
    expect(f.manager.runAgent).toHaveBeenCalledTimes(1);
    expect(result.finalText).toBe("第二次结果");
    expect(f.logger.warn).toHaveBeenCalled();
  });

  it("fails open when the reviewer returns null or throws", async () => {
    const f = fixture();
    f.runReview.mockResolvedValueOnce(null);
    const unchanged = await f.gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("原结果"),
      review: reviewConfig,
    });
    expect(unchanged.finalText).toBe("原结果");
    expect(f.manager.appendTimelineItem).not.toHaveBeenCalled();
    expect(f.manager.runAgent).not.toHaveBeenCalled();

    f.runReview.mockRejectedValueOnce(new Error("reviewer down"));
    const failed = await f.gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("原结果"),
      review: reviewConfig,
    });
    expect(failed.finalText).toBe("原结果");
    expect(f.logger.warn).toHaveBeenCalled();
  });

  it("skips internal, probe and classification agents and disabled review", async () => {
    for (const agent of [
      { internal: true },
      { labels: { "lark.modelProbe": "true" } },
      { labels: { "lark.substitute.classification": "group_category" } },
    ]) {
      const f = fixture({ agent });
      const result = await f.gate.applyToRun({
        agentId: "agent-1",
        prompt: "任务",
        result: runResult("原结果"),
        review: reviewConfig,
      });
      expect(result.finalText).toBe("原结果");
      expect(f.runReview).not.toHaveBeenCalled();
    }
    const disabled = fixture();
    const result = await disabled.gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("原结果"),
      review: { ...reviewConfig, enabled: false },
    });
    expect(result.finalText).toBe("原结果");
    expect(disabled.runReview).not.toHaveBeenCalled();
  });

  it("uses the agent session review override and scenario reviewer resolution", async () => {
    const f = fixture({ agent: { config: { review: { modelScenarioId: "reviewer" } } } });
    f.scenarios.push({
      id: "reviewer",
      name: "审核",
      provider: "openai",
      model: "gpt-5",
      thinkingOptionId: null,
    });
    await f.gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("结果"),
      review: reviewConfig,
    });
    expect(f.runReview.mock.calls[0]?.[0].target).toMatchObject({
      provider: "openai",
      model: "gpt-5",
      maxRounds: 2,
    });
  });

  it("passes the main model for mode 0 and runs same-session review hooks for mode 1", async () => {
    const modeZero = fixture();
    await modeZero.gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("结果"),
      review: { enabled: true, mode: 0, maxRounds: 1 },
    });
    expect(modeZero.runReview.mock.calls[0]?.[0]).toMatchObject({
      agentId: "agent-1",
      target: {
        mode: 0,
        provider: "deepseek",
        model: "deepseek-v4",
        maxRounds: 1,
      },
    });

    const begin = vi.fn();
    const end = vi.fn();
    const agent = {
      id: "agent-1",
      cwd: "/workspace",
      provider: "deepseek",
      internal: false,
      labels: {},
      config: { model: "deepseek-v4" },
    };
    const manager = {
      getAgent: vi.fn(() => agent),
      runAgent: vi.fn(),
      appendTimelineItem: vi.fn(),
    };
    const runReview = vi.fn(async () => ({
      passed: true,
      summary: "",
      suggestions: "",
      finalAnswer: "",
    }));
    const gate = new ModelReviewGate({
      manager: manager as unknown as AgentManager,
      scenarios: () => [],
      runReview,
      beginSameSessionReview: begin,
      endSameSessionReview: end,
    });
    await gate.applyToRun({
      agentId: "agent-1",
      prompt: "任务",
      result: runResult("结果"),
      review: { enabled: true, mode: 1, provider: "deepseek", model: "deepseek-review" },
    });
    expect(begin).toHaveBeenCalledWith("agent-1");
    expect(end).toHaveBeenCalledWith("agent-1");
    expect(runReview.mock.calls[0]?.[0]).toMatchObject({
      agentId: "agent-1",
      target: { mode: 1, provider: "deepseek", model: "deepseek-review" },
    });
  });

  it("reviews streamed timelines and appends the reviewed answer", async () => {
    const f = fixture();
    f.runReview.mockResolvedValue({
      passed: true,
      summary: "",
      suggestions: "",
      finalAnswer: "最终答案",
    });
    await f.gate.applyToStream({
      agentId: "agent-1",
      prompt: "任务",
      timeline: [timelineItem("流式结果")],
      review: reviewConfig,
    });
    expect(f.runReview.mock.calls[0]?.[0].currentResult).toBe("流式结果");
    expect(f.manager.appendTimelineItem).toHaveBeenCalledWith("agent-1", timelineItem("最终答案"));
  });

  it("builds reviewer prompts with task, result, activity, history and custom prompt", () => {
    const prompt = buildModelReviewPrompt({
      taskPrompt: "完成任务",
      currentResult: "当前结果",
      activity: "工具调用记录",
      round: 2,
      maxRounds: 3,
      history: [{ round: 1, passed: false, summary: "问题一", suggestions: "建议一" }],
      customPrompt: "检查数据来源",
    });
    expect(prompt).toContain("完成任务");
    expect(prompt).toContain("当前结果");
    expect(prompt).toContain("工具调用记录");
    expect(prompt).toContain("问题一");
    expect(prompt).toContain("建议一");
    expect(prompt).toContain("检查数据来源");
    expect(prompt).toContain("第 2 / 3 轮");
  });
});
