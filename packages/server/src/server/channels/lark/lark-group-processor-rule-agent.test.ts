import { expect, test, vi } from "vitest";
import type { AgentManager } from "../../agent/agent-manager.js";
import {
  buildLarkGroupProcessorRulePrompt,
  parseLarkGroupProcessorRuleVerdict,
  runLarkGroupProcessorRuleAgent,
} from "./lark-group-processor-rule-agent.js";
import { LarkGroupMessageProcessorSchema } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

test("static whitelist hits bypass AI allows while message and group AI denies remain", async () => {
  const processor = LarkGroupMessageProcessorSchema.parse({
    id: "p",
    name: "p",
    botId: "b",
    enabled: true,
    createdAt: "",
    updatedAt: "",
    processingType: "bash",
    bashScript: "true",
    target: { kind: "workspace", provider: "codex", cwd: "/repo", workspaceId: null },
    messageAllowlist: [
      { id: "static", type: "contains", value: "hello" },
      { id: "ai", type: "ai", description: "不应再次判断的白名单" },
    ],
    messageDenylist: [{ id: "deny", type: "ai", description: "私人问题" }],
  });
  const event: NormalizedLarkMessageEvent = {
    eventId: "e",
    messageId: "m",
    chatId: "c",
    chatType: "group",
    threadId: null,
    rootMessageId: null,
    openId: "u",
    unionId: null,
    displayName: "人",
    topicName: "",
    text: "hello",
    createTime: 1,
  };
  const audience = {
    passes: true,
    groupAllowRules: [],
    groupDenyRules: ["私人群"],
    groupWhitelistMatched: true,
    groupUserWhitelistMatched: true,
  };
  const prompt = await buildLarkGroupProcessorRulePrompt({
    processor,
    event,
    audience,
    chatName: "研发群",
    supplementalEvents: [{ ...event, text: "context" }],
  });
  expect(prompt).toContain('"messageAllow":[]');
  expect(prompt).not.toContain("不应再次判断");
  expect(prompt).toContain("私人问题");
  expect(prompt).toContain("私人群");
  expect(prompt).toContain("研发群");
  expect(prompt).toContain("context");
  expect(
    await buildLarkGroupProcessorRulePrompt({
      processor: { ...processor, messageDenylist: [] },
      event,
      audience: { ...audience, groupDenyRules: [] },
      chatName: null,
      supplementalEvents: [],
    }),
  ).toBeNull();
  await expect(
    buildLarkGroupProcessorRulePrompt({
      processor: { ...processor, messageDenylist: [{ id: "d", type: "contains", value: "hello" }] },
      event,
      audience,
      chatName: null,
      supplementalEvents: [],
    }),
  ).rejects.toThrow("消息规则");
  await expect(
    buildLarkGroupProcessorRulePrompt({
      processor,
      event,
      audience: { ...audience, passes: false },
      chatName: null,
      supplementalEvents: [],
    }),
  ).rejects.toThrow("群或用户规则");
});

test.each([
  ['{"proceed":true}', true],
  ['{"proceed":false}', false],
  ['```json\n{"proceed":true}\n```', true],
])("accepts a single boolean verdict %s", (text, expected) => {
  expect(parseLarkGroupProcessorRuleVerdict(text)).toBe(expected);
});

test.each([
  "",
  "true",
  "null",
  "[]",
  '{"proceed":"false"}',
  '{"proceed":true}\n{"proceed":false}',
  'prefix {"proceed":true}',
])("fails rather than running Bash for an invalid Agent verdict %s", (text) => {
  expect(() => parseLarkGroupProcessorRuleVerdict(text)).toThrow("有效");
});

test.each(["cancel", "timeout"] as const)(
  "cancels the owned classifier on %s and rejects late completion",
  async (reason) => {
    const controller = new AbortController();
    let finish!: (result: { finalText: string; canceled: boolean }) => void;
    const runAgent = vi.fn(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const cancelAgentRun = vi.fn(async () => undefined);
    const result = runLarkGroupProcessorRuleAgent({
      manager: { runAgent, cancelAgentRun } as unknown as AgentManager,
      agentId: "classifier",
      prompt: "test",
      signal: controller.signal,
      timeoutMs: reason === "timeout" ? 10 : 1000,
    });
    const assertion = expect(result).rejects.toThrow(reason === "timeout" ? "超时" : "取消");
    if (reason === "cancel") controller.abort();
    await assertion;
    expect(cancelAgentRun).toHaveBeenCalledWith("classifier");
    expect(runAgent.mock.calls).toHaveLength(1);
    finish({ finalText: '{"proceed":true}', canceled: false });
  },
);

test("never starts a classifier after cancellation before admission", async () => {
  const controller = new AbortController();
  controller.abort();
  const runAgent = vi.fn();
  await expect(
    runLarkGroupProcessorRuleAgent({
      manager: { runAgent, cancelAgentRun: vi.fn() } as unknown as AgentManager,
      agentId: "classifier",
      prompt: "test",
      signal: controller.signal,
    }),
  ).rejects.toThrow();
  expect(runAgent).not.toHaveBeenCalled();
});
