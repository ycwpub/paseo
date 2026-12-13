import { describe, expect, test } from "vitest";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import {
  createAudienceRuleGroup,
  createConversationRule,
  createMessageRule,
  createSubstituteRuleFormLists,
  createUserRule,
  assertLarkMessageRuleInputSupported,
  validateSubstituteRuleFormLists,
} from "./lark-substitute-rule-form-model";

function mode(overrides: Partial<LarkSubstituteMode> = {}): LarkSubstituteMode {
  return {
    id: "mode-1",
    name: "研发替身",
    enabled: true,
    botId: "bot-1",
    privateScan: {
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 20,
    },
    disclosure: { enabled: true, prompt: "【机器人代答】" },
    customPrompt: "",
    delaySeconds: 60,
    autoArchiveAgent: false,
    groupCategoryAutoArchiveAgent: false,
    activeTimeRanges: [],
    allowlist: [],
    denylist: [],
    target: {
      kind: "workspace",
      provider: "aiden_codex",
      model: "gpt-5.6",
      cwd: "/repo",
      workspaceId: null,
    },
    createdAt: "2026-09-05T00:00:00.000Z",
    updatedAt: "2026-09-05T00:00:00.000Z",
    ...overrides,
  };
}

describe("Lark substitute rule form model", () => {
  test("creates an empty regex message rule by default", () => {
    expect(createMessageRule()).toMatchObject({ type: "regex", pattern: "" });
  });

  test("rejects raw-field rules on older hosts while preserving body matching", () => {
    const raw = {
      messageAllowlist: [],
      messageDenylist: [
        {
          id: "d",
          type: "contains" as const,
          value: "x",
          input: { type: "raw_message" as const, path: "message.content.text" },
        },
      ],
    };
    expect(() => assertLarkMessageRuleInputSupported(raw, false)).toThrow(/更新.*daemon/u);
    expect(() => assertLarkMessageRuleInputSupported(raw, true)).not.toThrow();
    expect(() =>
      assertLarkMessageRuleInputSupported(
        {
          messageAllowlist: [{ id: "a", type: "equals", value: "x" }],
          messageDenylist: [
            { id: "d", type: "contains", value: "x", input: { type: "message_text" } },
          ],
        },
        false,
      ),
    ).not.toThrow();
  });

  test("trims and retains extraction paths in both lists through edit and save", () => {
    const lists = createSubstituteRuleFormLists(
      mode({
        messageAllowlist: [
          {
            id: "allow",
            type: "equals",
            value: " x ",
            input: { type: "raw_message", path: " message.content.text " },
          },
        ],
        messageDenylist: [
          {
            id: "deny",
            type: "regex",
            pattern: "^x$",
            input: { type: "raw_message", path: " message.body.content.text " },
          },
        ],
      }),
    );
    expect(validateSubstituteRuleFormLists(lists)).toMatchObject({
      messageAllowlist: [{ input: { type: "raw_message", path: "message.content.text" } }],
      messageDenylist: [{ input: { type: "raw_message", path: "message.body.content.text" } }],
    });
  });

  test.each([
    "",
    "content.text",
    "body.content.text",
    "message.content..text",
    "message.content[*]",
  ])("rejects invalid extraction path %j", (path) => {
    const lists = createSubstituteRuleFormLists(
      mode({
        messageAllowlist: [
          {
            id: "allow",
            type: "contains",
            value: "x",
            input: { type: "raw_message", path },
          },
        ],
      }),
    );
    expect(() => validateSubstituteRuleFormLists(lists)).toThrow(/消息白名单第 1 行.*取值路径/u);
  });

  test.each(["message.content", "message_content.text", "message_text"])(
    "saves supported extraction path %s in both message lists",
    (path) => {
      const rule = {
        id: "rule",
        type: "equals" as const,
        value: "x",
        input: { type: "raw_message" as const, path },
      };
      const lists = createSubstituteRuleFormLists(
        mode({ messageAllowlist: [rule], messageDenylist: [rule] }),
      );
      expect(validateSubstituteRuleFormLists(lists)).toMatchObject({
        messageAllowlist: [rule],
        messageDenylist: [rule],
      });
    },
  );

  test("splits legacy audience and message rules into four lists", () => {
    const lists = createSubstituteRuleFormLists(
      mode({
        allowlist: [
          { id: "user", type: "user", openId: "ou_user", name: "李四", email: null },
          { id: "question", type: "question_type", description: "研发问题" },
        ],
        denylist: [
          { id: "group", type: "group", chatId: "oc_group", groupId: "1", name: "闲聊群" },
          { id: "question-deny", type: "question_type", description: "薪酬问题" },
        ],
      }),
    );

    expect(lists.audienceAllowRuleGroups).toEqual([
      {
        id: "legacy-user",
        conversationRules: [{ id: "user-private", type: "private" }],
        userRules: [
          {
            id: "user-open-id",
            type: "user_open_id",
            openId: "ou_user",
            name: "李四",
            email: null,
          },
        ],
      },
    ]);
    expect(lists.audienceDenyRuleGroups).toEqual([
      {
        id: "legacy-group",
        conversationRules: [
          { id: "group", type: "group", chatId: "oc_group", groupId: "1", name: "闲聊群" },
        ],
        userRules: [{ id: "group-all-senders", type: "all" }],
      },
    ]);
    expect(lists.messageAllowlist).toEqual([
      { id: "question", type: "ai", description: "研发问题" },
    ]);
    expect(lists.messageDenylist).toEqual([
      { id: "question-deny", type: "ai", description: "薪酬问题" },
    ]);
  });

  test("creates all conversation and sender types", () => {
    expect(createConversationRule("group")).toMatchObject({ type: "group", chatId: "" });
    expect(createConversationRule("group_ai_category")).toMatchObject({
      type: "group_ai_category",
      description: "",
    });
    expect(createConversationRule("private")).toMatchObject({ type: "private" });
    expect(createConversationRule("bot")).toMatchObject({ type: "bot" });
    expect(createConversationRule("all_groups")).toMatchObject({ type: "all_groups" });
    expect(createConversationRule("all")).toMatchObject({ type: "all" });
    expect(createConversationRule("group_name_regex")).toMatchObject({
      type: "group_name_regex",
      pattern: "",
    });
    expect(createConversationRule("python")).toMatchObject({ type: "python", script: "" });
    expect(createUserRule("all_users")).toMatchObject({ type: "all_users" });
    expect(createUserRule("user_name")).toMatchObject({ type: "user_name", name: "" });
    expect(createUserRule("user_open_id")).toMatchObject({
      type: "user_open_id",
      openId: "",
    });
    expect(createUserRule("bot_app_id")).toMatchObject({ type: "bot_app_id", appId: "" });
    expect(createUserRule("bot_name")).toMatchObject({ type: "bot_name", name: "" });
    expect(createUserRule("all_bots")).toMatchObject({ type: "all_bots" });
    expect(createUserRule("all")).toMatchObject({ type: "all" });
    expect(createUserRule("python")).toMatchObject({ type: "python", script: "" });
    expect(createMessageRule("ai")).toMatchObject({ type: "ai", description: "" });
    expect(createMessageRule("regex")).toMatchObject({ type: "regex", pattern: "" });
    expect(createMessageRule("python")).toMatchObject({ type: "python", script: "" });
    expect(createMessageRule("equals")).toMatchObject({ type: "equals", value: "" });
    expect(createMessageRule("contains")).toMatchObject({ type: "contains", value: "" });
    expect(createMessageRule("not_contains")).toMatchObject({ type: "not_contains", value: "" });
    expect(createMessageRule("starts_with")).toMatchObject({ type: "starts_with", value: "" });
    expect(createMessageRule("ends_with")).toMatchObject({ type: "ends_with", value: "" });
    expect(createAudienceRuleGroup()).toMatchObject({
      conversationRules: [{ type: "group" }],
      userRules: [{ type: "all_users" }],
    });
  });

  test("retains not_contains through editing and validates both lists", () => {
    const rule = {
      id: "not-contains",
      type: "not_contains" as const,
      value: " blocked ",
      input: { type: "raw_message" as const, path: " message_content.text " },
    };
    const lists = createSubstituteRuleFormLists(
      mode({ messageAllowlist: [rule], messageDenylist: [rule] }),
    );
    expect(validateSubstituteRuleFormLists(lists)).toMatchObject({
      messageAllowlist: [
        { ...rule, value: "blocked", input: { type: "raw_message", path: "message_content.text" } },
      ],
      messageDenylist: [
        { ...rule, value: "blocked", input: { type: "raw_message", path: "message_content.text" } },
      ],
    });
    for (const field of ["messageAllowlist", "messageDenylist"] as const) {
      expect(() =>
        validateSubstituteRuleFormLists({
          ...lists,
          [field]: [{ ...rule, value: " \n " }],
        }),
      ).toThrow(/请输入匹配内容/u);
    }
  });

  test("migrates saved email rules with an open_id to open_id rules", () => {
    const lists = createSubstituteRuleFormLists(
      mode({
        audienceAllowRuleGroups: [
          {
            id: "saved",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [
              {
                id: "email",
                type: "user_email",
                email: "alice@example.com",
                openId: "ou_alice",
                name: "张三",
              },
            ],
          },
        ],
      }),
    );

    expect(lists.audienceAllowRuleGroups[0]?.userRules[0]).toEqual({
      id: "email",
      type: "user_open_id",
      openId: "ou_alice",
      name: "张三",
      email: "alice@example.com",
    });
  });

  test("requires both layers and validates their values", () => {
    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [
          {
            id: "missing-user",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [],
          },
        ],
        audienceDenyRuleGroups: [],
        messageAllowlist: [],
        messageDenylist: [],
      }),
    ).toThrow("至少需要一条第二层规则");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [
          {
            id: "invalid-regex",
            conversationRules: [{ id: "regex", type: "group_name_regex", pattern: "[" }],
            userRules: [{ id: "all-users", type: "all_users" }],
          },
        ],
        audienceDenyRuleGroups: [],
        messageAllowlist: [],
        messageDenylist: [],
      }),
    ).toThrow("正则表达式无效");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [
          {
            id: "invalid-email",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [
              {
                id: "email",
                type: "user_email",
                email: "invalid",
                openId: null,
                name: null,
              },
            ],
          },
        ],
        audienceDenyRuleGroups: [],
        messageAllowlist: [],
        messageDenylist: [],
      }),
    ).toThrow("有效的用户邮箱");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [
          {
            id: "invalid-bot",
            conversationRules: [{ id: "bot", type: "bot" }],
            userRules: [{ id: "bot-app", type: "bot_app_id", appId: " " }],
          },
        ],
        audienceDenyRuleGroups: [],
        messageAllowlist: [],
        messageDenylist: [],
      }),
    ).toThrow("请输入机器人 app_id");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [
          {
            id: "invalid-open-id",
            conversationRules: [{ id: "private", type: "private" }],
            userRules: [
              { id: "open-id", type: "user_open_id", openId: " ", name: null, email: null },
            ],
          },
        ],
        audienceDenyRuleGroups: [],
        messageAllowlist: [],
        messageDenylist: [],
      }),
    ).toThrow("请选择用户或输入用户 open_id");
  });

  test("validates ai, regex, and python message rules", () => {
    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [],
        audienceDenyRuleGroups: [],
        messageAllowlist: [{ id: "ai", type: "ai", description: " " }],
        messageDenylist: [],
      }),
    ).toThrow("请输入 AI 描述");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [],
        audienceDenyRuleGroups: [],
        messageAllowlist: [{ id: "regex", type: "regex", pattern: "[" }],
        messageDenylist: [],
      }),
    ).toThrow("正则表达式无效");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [],
        audienceDenyRuleGroups: [],
        messageAllowlist: [{ id: "python", type: "python", script: " " }],
        messageDenylist: [],
      }),
    ).toThrow("请输入 Python 脚本");

    expect(() =>
      validateSubstituteRuleFormLists({
        audienceAllowRuleGroups: [],
        audienceDenyRuleGroups: [],
        messageAllowlist: [{ id: "equals", type: "equals", value: " " }],
        messageDenylist: [],
      }),
    ).toThrow("请输入匹配内容");
  });

  test("migrates deprecated question rules to ai message rules", () => {
    const lists = createSubstituteRuleFormLists(
      mode({
        questionAllowlist: [{ id: "old", description: "研发问题" }],
        questionDenylist: [{ id: "old-deny", description: "薪酬问题" }],
      }),
    );
    expect(lists.messageAllowlist).toEqual([{ id: "old", type: "ai", description: "研发问题" }]);
    expect(lists.messageDenylist).toEqual([
      { id: "old-deny", type: "ai", description: "薪酬问题" },
    ]);
  });
});
