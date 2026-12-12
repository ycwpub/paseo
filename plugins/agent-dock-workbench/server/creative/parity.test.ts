import { expect, it } from "vitest";
import { assistPrompt, formatAssistContext, sanitizeTitle } from "./llm.js";
import { exportTrace, type TraceEvent } from "./trace.js";

it("formats AgentDock context fields, bounded recent samples, and inferred variables", () => {
  const context = {
    field: "标题",
    purpose: "调查",
    agentName: "Agent",
    cwd: "/tmp/project",
    variables: ["owner"],
    sampleMessages: Array.from({ length: 14 }, () => "x".repeat(400)),
    recentMessages: [{ role: "user", text: "hello\n world" }],
    maxChars: 10,
    extra: "事实",
    custom: "扩展",
  };
  const formatted = formatAssistContext(context, "请找 {{orderId}}");
  expect(formatted).toContain("输入框 / 字段：标题");
  expect(formatted).toContain("{{owner}}、{{orderId}}");
  expect(formatted).toContain("[user] hello world");
  expect(formatted).toContain("custom：扩展");
  expect(formatted).not.toContain("x".repeat(301));
  expect(formatted).not.toContain("13.");
  const prompt = assistPrompt({ mode: "title_generate", text: "问题", context });
  expect(prompt.prompt).toContain("建议长度上限");
  expect(prompt.systemPrompt).toContain("10");
});

it("uses source title cleanup and its output safety cap", () => {
  expect(sanitizeTitle("## 标题：**「排查加载慢。」**\n多余内容", 32)).toBe("排查加载慢");
  expect(sanitizeTitle("中".repeat(100), 32)).toHaveLength(32);
});
it("summarizes actual events and errors after redaction in JSON and readable Markdown", async () => {
  const events: TraceEvent[] = [
    { seq: 1, turnId: "turn", item: { type: "user_message", text: "Request" } },
    {
      seq: 2,
      turnId: "turn",
      item: {
        type: "tool_call",
        status: "failed",
        error: "api_key=PRIVATE_SECRET",
        name: "fixture",
      },
    },
    { seq: 3, turnId: "turn", item: { type: "reasoning", text: "Reasoning" } },
    {
      seq: 4,
      turnId: "turn",
      item: { type: "error", message: "token=PRIVATE_SECRET", code: "FAILURE" },
    },
  ];
  const source = {
    snapshot: async () => ({ agent: {}, upperBound: 4, epoch: "fixed" }),
    page: async (after: number) => events.filter((event) => event.seq > after),
  };
  const json = await exportTrace(source, { agentId: "agent", format: "json" }, ["PRIVATE_SECRET"]);
  expect(JSON.parse(json.content).summary).toMatchObject({
    exportedEventCount: 4,
    turnCount: 1,
    toolCallCount: 1,
    failedToolCallCount: 1,
    errorCount: 1,
    errors: [expect.objectContaining({ seq: 4, code: "FAILURE" })],
  });
  const markdown = await exportTrace(source, { agentId: "agent", format: "md" }, [
    "PRIVATE_SECRET",
  ]);
  expect(markdown.content).toContain("## 汇总");
  expect(markdown.content).toContain("<details><summary>推理");
  expect(markdown.content).toContain("完整 canonical 记录");
  expect(markdown.content).not.toContain("PRIVATE_SECRET");
});
