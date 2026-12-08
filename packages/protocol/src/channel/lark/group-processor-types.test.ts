import { describe, expect, test } from "vitest";
import {
  DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT,
  DEFAULT_LARK_GROUP_PROCESSOR_DELAY_SECONDS,
  LarkGroupMessageProcessorCreateInputSchema,
} from "./group-processor-types.js";
import * as groupProcessor from "./group-processor-types.js";
import * as messages from "../../messages.js";

describe("Lark group message processor types", () => {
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
    expect(processor.autoArchiveAgent).toBe(true);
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

  test("defaults source policy to human only with no sender ids", () => {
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

    expect(processor.source).toEqual({ kinds: ["human"], senderIds: [] });
  });

  test("accepts explicit sender kinds and sender ids", () => {
    const processor = LarkGroupMessageProcessorCreateInputSchema.parse({
      name: "报警机器人监听",
      enabled: true,
      botId: "bot-1",
      source: { kinds: ["bot", "app"], senderIds: ["cli_argos"] },
      replyPrompt: "回答问题",
      target: {
        kind: "workspace",
        cwd: "/tmp/project",
        workspaceId: null,
        projectId: null,
      },
    });

    expect(processor.source).toEqual({ kinds: ["bot", "app"], senderIds: ["cli_argos"] });
  });

  test("rejects an empty sender-kind set", () => {
    expect(() =>
      LarkGroupMessageProcessorCreateInputSchema.parse({
        name: "报警机器人监听",
        enabled: true,
        botId: "bot-1",
        source: { kinds: [], senderIds: [] },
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
