import { describe, expect, test } from "vitest";
import {
  DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT,
  DEFAULT_LARK_GROUP_PROCESSOR_DELAY_SECONDS,
  LarkGroupMessageProcessorCreateInputSchema,
} from "./group-processor-types.js";
import * as groupProcessor from "./group-processor-types.js";
import * as messages from "../../messages.js";

describe("Lark group message processor types", () => {
  test.each([
    { messageAllowlist: [{ id: "a", type: "ai", description: "支付问题" }] },
    { messageDenylist: [{ id: "d", type: "ai", description: "私人问题" }] },
    { questionDenylist: [{ id: "q", description: "私人问题" }] },
    {
      audienceAllowRuleGroups: [
        {
          id: "g",
          conversationRules: [{ id: "c", type: "group_ai_category", description: "研发群" }],
          userRules: [{ id: "u", type: "all_users" }],
        },
      ],
    },
  ])("accepts Bash AI rules on the wire and validates the Agent at save: %j", (rules) => {
    const input = LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "Bash",
      enabled: true,
      botId: "bot",
      processingType: "bash",
      bashScript: "true",
      target: { kind: "workspace", cwd: "/tmp", workspaceId: null },
      ...rules,
    });
    expect(groupProcessor.larkGroupProcessorRequiresRuleAgent(input)).toBe(true);
    expect(groupProcessor.hasLarkGroupProcessorBashCompatibleRules(input)).toBe(false);
    expect(
      groupProcessor.hasLarkGroupProcessorBashCompatibleRules({
        ...input,
        target: { ...input.target, provider: "codex" },
      }),
    ).toBe(true);
  });
  test("applies realtime, scan, context, and archive defaults", () => {
    const processor = LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "研发群自动答疑",
      enabled: true,
      botId: "bot-1",
      replyPrompt: "结合上下文回答工作问题",
      target: {
        kind: "workspace",
        cwd: "/tmp/project",
        workspaceId: null,
        projectId: null,
      },
    });
    expect(processor.realtime).toEqual({
      enabled: true,
      delaySeconds: DEFAULT_LARK_GROUP_PROCESSOR_DELAY_SECONDS,
    });
    expect(processor.scan).toEqual({
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 10,
    });
    expect(processor.context).toEqual({
      previousMessageCount: DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT,
      followingMessageCount: DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT,
    });
    expect(processor.autoArchiveAgent).toBe(false);
  });
  test("rejects a message rule with an unknown match type", () => {
    expect(() =>
      LarkGroupMessageProcessorCreateInputSchema.parse({
        name: "研发群自动答疑",
        enabled: true,
        botId: "bot-1",
        messageAllowlist: [{ id: "m", type: "fuzzy", script: "result = True" }],
        replyPrompt: "回答问题",
        target: {
          kind: "workspace",
          cwd: "/tmp/project",
          workspaceId: null,
          projectId: null,
        },
      }),
    ).toThrow();
  });

  test("creates configuration without a separate sender source policy", () => {
    const processor = LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "研发群自动答疑",
      enabled: true,
      botId: "bot-1",
      replyPrompt: "结合上下文回答工作问题",
      target: {
        kind: "workspace",
        cwd: "/tmp/project",
        workspaceId: null,
        projectId: null,
      },
    });

    expect(processor).not.toHaveProperty("source");
  });

  test("configures sender scope through audience rules", () => {
    const processor = LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "报警机器人监听",
      enabled: true,
      botId: "bot-1",
      audienceAllowRuleGroups: [
        {
          id: "argos",
          conversationRules: [{ id: "groups", type: "all_groups" }],
          userRules: [{ id: "bot", type: "bot_app_id", appId: "cli_argos" }],
        },
      ],
      replyPrompt: "回答问题",
      target: {
        kind: "workspace",
        cwd: "/tmp/project",
        workspaceId: null,
        projectId: null,
      },
    });

    expect(processor.audienceAllowRuleGroups?.[0]?.userRules).toEqual([
      { id: "bot", type: "bot_app_id", appId: "cli_argos" },
    ]);
    expect(processor).not.toHaveProperty("source");
  });

  test("parses ai, regex, and python message rules", () => {
    const parsed = LarkGroupMessageProcessorCreateInputSchema.parse({
      ...legacy,
      messageAllowlist: [
        { id: "a", type: "ai", description: "工作问题" },
        { id: "r", type: "regex", pattern: "^bug" },
        { id: "p", type: "python", script: "result = '结算' in value" },
      ],
      messageDenylist: [{ id: "d", type: "regex", pattern: "闲聊" }],
    });
    expect(parsed.messageAllowlist).toEqual([
      { id: "a", type: "ai", description: "工作问题" },
      { id: "r", type: "regex", pattern: "^bug" },
      { id: "p", type: "python", script: "result = '结算' in value" },
    ]);
    expect(parsed.messageDenylist).toEqual([{ id: "d", type: "regex", pattern: "闲聊" }]);
  });
});

const legacy = {
  name: "处理器",
  enabled: true,
  botId: "bot",
  replyPrompt: "回答",
  target: { kind: "workspace", cwd: "/repo", workspaceId: null },
};

describe.each([
  ["create", groupProcessor.LarkGroupMessageProcessorCreateInputSchema, legacy],
  ["update", groupProcessor.LarkGroupMessageProcessorUpdateInputSchema, legacy],
  [
    "persisted",
    groupProcessor.LarkGroupMessageProcessorSchema,
    { ...legacy, id: "processor", createdAt: "2026-12-04", updatedAt: "2026-12-04" },
  ],
])("group processor %s defaults and limits", (_name, schema, input) => {
  test("keeps legacy processing type optional and leaves the reply prompt unchanged", () => {
    const parsed = schema.parse(input);
    expect(parsed.processingType ?? "ai").toBe("ai");
    expect(parsed).not.toHaveProperty("processingType");
    expect(parsed.replyPrompt).toBe(input.replyPrompt);
  });

  test("round trips Bash scripts without trimming or requiring AI configuration", () => {
    const bashScript = "  message={{message}}\nprintf '%s\\n' \"$message\"\n";
    expect(
      schema.parse(JSON.parse(JSON.stringify({ ...input, processingType: "bash", bashScript }))),
    ).toMatchObject({ processingType: "bash", bashScript });
  });

  test("keeps Bash semantic rules readable even when its Agent target is incomplete", () => {
    const messageDenylist = [{ id: "d", type: "ai", description: "私人问题" }];
    expect(
      schema.parse({
        ...input,
        processingType: "bash",
        bashScript: "true",
        messageDenylist,
      }).messageDenylist,
    ).toEqual(messageDenylist);
  });

  test.each([undefined, "", " \t\n"])("rejects empty Bash script %j", (bashScript) => {
    const result = schema.safeParse({ ...input, processingType: "bash", bashScript });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("empty Bash script accepted");
    expect(result.error.issues[0]?.path).toEqual(["bashScript"]);
  });

  test("accepts AI with an empty Bash draft and rejects unknown processing types", () => {
    expect(schema.safeParse({ ...input, processingType: "ai", bashScript: "" }).success).toBe(true);
    expect(schema.safeParse({ ...input, processingType: "python" }).success).toBe(false);
  });

  test("retains extracted inputs in whitelist and blacklist configurations", () => {
    const rule = {
      id: "field",
      type: "regex",
      pattern: "^ots",
      input: { type: "raw_message", path: "message.body.content.text" },
    };
    const parsed = schema.parse(
      JSON.parse(
        JSON.stringify({
          ...input,
          messageAllowlist: [rule],
          messageDenylist: [rule],
        }),
      ),
    );
    expect(parsed.messageAllowlist).toEqual([rule]);
    expect(parsed.messageDenylist).toEqual([rule]);
  });

  test("leaves legacy dialogue rounds optional with a runtime fallback of ten", () => {
    const parsed = schema.parse(input);
    expect(parsed.maxBotDialogueRounds).toBeUndefined();
    expect(parsed.maxBotDialogueRounds ?? messages.DEFAULT_LARK_BOT_DIALOGUE_ROUNDS).toBe(10);
  });

  test.each([1, 10, 100])("retains %s configured rounds", (rounds) => {
    expect(schema.parse({ ...input, maxBotDialogueRounds: rounds }).maxBotDialogueRounds).toBe(
      rounds,
    );
  });

  test.each([0, 101, 1.5, "10", null])("rejects invalid configured rounds %s", (rounds) => {
    expect(schema.safeParse({ ...input, maxBotDialogueRounds: rounds }).success).toBe(false);
  });

  test("defaults an omitted reply prompt to safe context-aware work answers", () => {
    const { replyPrompt: _replyPrompt, ...withoutPrompt } = input;
    const prompt = schema.parse(withoutPrompt).replyPrompt;
    expect(prompt).toBe(groupProcessor.DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT);
    expect(messages.DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT).toBe(prompt);
    expect(prompt).toContain("结合群聊上下文");
    expect(prompt).toContain("当前工作问题");
    expect(prompt).toContain("仅回答工作相关问题");
    expect(prompt).toContain("禁止泄露隐私信息");
    expect(prompt).toContain("禁止代替用户做承诺");
  });

  test.each(["", "自定义回答", "  保留格式\n"])("preserves custom reply prompt %j", (prompt) => {
    expect(schema.parse({ ...input, replyPrompt: prompt }).replyPrompt).toBe(prompt);
  });
});

describe("group processor task processing results", () => {
  const task = {
    id: "task",
    processorId: "processor",
    processorName: "processor",
    botId: "bot",
    source: "listener",
    chatId: "chat",
    chatName: null,
    messageId: "message",
    senderOpenId: null,
    senderName: null,
    content: "message",
    status: "completed",
    scheduledAt: null,
    startedAt: null,
    completedAt: null,
    agentId: null,
    error: null,
    failureStage: null,
    createdAt: "2026-12-09",
    updatedAt: "2026-12-09",
  };

  test("keeps legacy tasks valid without processing fields", () => {
    const parsed = groupProcessor.LarkGroupMessageProcessorTaskSchema.parse(task);
    expect(parsed).not.toHaveProperty("processingType");
    expect(parsed).not.toHaveProperty("bashResult");
  });

  test.each([0, 7, null])("retains stored Bash output and exit code %j", (exitCode) => {
    const result = { stdout: " output\n", stderr: " error\n", exitCode };
    expect(
      groupProcessor.LarkGroupMessageProcessorTaskSchema.parse({
        ...task,
        processingType: "bash",
        bashResult: result,
      }),
    ).toMatchObject({ processingType: "bash", bashResult: result });
  });

  test.each([undefined, "0", 1.5])("rejects invalid exit code %j", (exitCode) => {
    expect(
      groupProcessor.LarkGroupMessageProcessorTaskSchema.safeParse({
        ...task,
        bashResult: { stdout: "", stderr: "", exitCode },
      }).success,
    ).toBe(false);
  });
});

describe("group processor rule configuration", () => {
  test("keeps absent legacy lists distinct from explicit empty lists", () => {
    expect(LarkGroupMessageProcessorCreateInputSchema.parse(legacy)).not.toHaveProperty(
      "audienceAllowRuleGroups",
    );
    expect(
      LarkGroupMessageProcessorCreateInputSchema.parse({ ...legacy, audienceAllowRuleGroups: [] }),
    ).toHaveProperty("audienceAllowRuleGroups", []);
  });
  test("parses the shared substitute rule shapes", () => {
    const rules = {
      audienceAllowRuleGroups: [
        {
          id: "a",
          conversationRules: [{ id: "c", type: "all_groups" }],
          userRules: [{ id: "u", type: "all_users" }],
        },
      ],
      audienceDenyRuleGroups: [],
      questionAllowlist: [{ id: "q", description: "工作问题" }],
      questionDenylist: [],
      activeTimeRanges: [
        { id: "t", weekdays: [1], startTime: "22:00", endTime: "02:00", timezone: "Asia/Shanghai" },
      ],
    };
    expect(LarkGroupMessageProcessorCreateInputSchema.parse({ ...legacy, ...rules })).toMatchObject(
      rules,
    );
  });
  test("rejects invalid timezones before they can break the listener or scanner", () => {
    const result = LarkGroupMessageProcessorCreateInputSchema.safeParse({
      ...legacy,
      activeTimeRanges: [
        {
          id: "t",
          weekdays: [1],
          startTime: "09:00",
          endTime: "18:00",
          timezone: "Not/A-Timezone",
        },
      ],
    });
    expect(result.success).toBe(false);
    if (result.success) throw new Error("invalid timezone accepted");
    expect(result.error.issues[0]?.path).toEqual(["activeTimeRanges", 0, "timezone"]);
  });
});
