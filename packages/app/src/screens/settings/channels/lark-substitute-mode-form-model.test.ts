import { describe, expect, test } from "vitest";
import {
  DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
  DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
  DEFAULT_LARK_SUBSTITUTE_GROUP_FOLLOWING_MESSAGE_COUNT,
  DEFAULT_LARK_SUBSTITUTE_GROUP_PREVIOUS_MESSAGE_COUNT,
  DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_EXCLUDE_RECENT_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_PREVIOUS_MESSAGE_COUNT,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
  type LarkChannelBotStatus,
  type LarkSubstituteMode,
  type LarkPromptVariable,
} from "@getpaseo/protocol/messages";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
  type LarkSubstituteModeFormState,
} from "./lark-substitute-mode-form-model";

const testBot = { id: "bot", appId: "app" } as LarkChannelBotStatus;

function validForm() {
  return {
    ...createSubstituteModeFormState(null, []),
    name: "工作替身",
    botId: "bot",
    provider: "codex",
    model: "gpt",
    cwd: "/repo",
  };
}

function saveForm(form: LarkSubstituteModeFormState) {
  return buildSubstituteModeInput({
    form,
    selectedBot: testBot,
  });
}

function storedMode(): LarkSubstituteMode {
  return {
    ...saveForm(validForm()),
    autoArchiveAgent: false,
    id: "mode",
    createdAt: "2026-12-04",
    updatedAt: "2026-12-04",
  };
}

describe("substitute dialogue limits and editable prompts", () => {
  test("defaults new and legacy task lists to processed messages", () => {
    for (const mode of [null, storedMode()]) {
      expect(createSubstituteModeFormState(mode, [testBot])).toMatchObject({
        taskListScope: "processed",
      });
    }
  });

  test.each([
    "processed",
    "group_whitelist",
    "group_user_whitelist",
    "group_user_message_whitelist",
  ] as const)("round trips task list scope %s", (taskListScope) => {
    const form = { ...validForm(), taskListScope };
    const saved = saveForm(form);
    expect(saved).toMatchObject({ taskListScope });
    expect(createSubstituteModeFormState({ ...storedMode(), ...saved }, [testBot])).toMatchObject({
      taskListScope,
    });
  });

  test.each([
    [{ name: "message_text", type: "regex", pattern: "(.*)" }],
    [
      { name: "duplicate", type: "regex", pattern: "(.*)" },
      { name: "duplicate", type: "python", script: 'result = "ok"' },
    ],
    [{ name: " ", type: "regex", pattern: "(.*)" }],
    [{ name: "invalid-name", type: "regex", pattern: "(.*)" }],
    [{ name: "value", type: "regex", pattern: "[" }],
    [
      {
        name: "value",
        type: "regex",
        pattern: "(.*)",
        input: { type: "raw_message", path: "content..text" },
      },
    ],
    [{ name: "value", type: "python", script: " " }],
  ] satisfies LarkPromptVariable[][])(
    "rejects invalid prompt variables on save: %j",
    (...promptVariables) => {
      expect(() => saveForm({ ...validForm(), promptVariables })).toThrow("提示词变量");
    },
  );

  test.each([
    [false, true],
    [true, false],
    [false, false],
    [true, true],
  ])(
    "round trips independent prompt inputs %s/%s and extraction settings",
    (includeCurrentMessage, includeInvocationContext) => {
      const promptVariables: LarkPromptVariable[] = [
        {
          name: "order_id",
          type: "regex",
          pattern: "order=(\\w+)",
          input: { type: "raw_message", path: "message.content.text" },
        },
        { name: "summary", type: "python", script: 'result = message_text + "!"' },
      ];
      const mode = {
        ...storedMode(),
        includeCurrentMessage,
        includeInvocationContext,
        promptVariables,
      };
      const form = createSubstituteModeFormState(mode, [testBot]);
      expect(form).toMatchObject({
        includeCurrentMessage,
        includeInvocationContext,
        promptVariables,
      });
      expect(saveForm(form)).toMatchObject({
        includeCurrentMessage,
        includeInvocationContext,
        promptVariables,
      });
      expect(mode.promptVariables).toEqual(promptVariables);
    },
  );

  test("defaults new and legacy prompt settings to independent enabled inputs and no variables", () => {
    const legacy = storedMode();
    delete legacy.includeCurrentMessage;
    delete legacy.includeInvocationContext;
    delete legacy.promptVariables;
    for (const mode of [null, legacy]) {
      const form = createSubstituteModeFormState(mode, [testBot]);
      expect(form).toMatchObject({
        includeCurrentMessage: true,
        includeInvocationContext: true,
        promptVariables: [],
      });
      expect(saveForm({ ...form, name: "替身", provider: "codex", model: "gpt" })).toMatchObject({
        includeCurrentMessage: true,
        includeInvocationContext: true,
        promptVariables: [],
      });
    }
  });

  test.each([true, false])("preserves Agent controls and archive choice %s on edit", (archive) => {
    const mode = storedMode();
    mode.target = { ...mode.target, modeId: "read-only", thinkingOptionId: "high" };
    mode.autoArchiveAgent = archive;
    const form = createSubstituteModeFormState(mode, [testBot]);
    expect(form).toMatchObject({ modeId: "read-only", thinkingOptionId: "high" });
    expect(saveForm(form)).toMatchObject({
      target: { modeId: "read-only", thinkingOptionId: "high" },
      autoArchiveAgent: archive,
    });
  });

  test("inherits bot Agent controls for a new substitute without changing archive default", () => {
    const bot = {
      ...testBot,
      target: { ...storedMode().target, modeId: "safe", thinkingOptionId: "low" },
    };
    const form = createSubstituteModeFormState(null, [bot]);
    expect(form).toMatchObject({
      modeId: "safe",
      thinkingOptionId: "low",
      autoArchiveAgent: false,
    });
  });

  test("starts new modes at ten rounds and saves the numeric limit", () => {
    const form = validForm();
    expect(form.maxBotDialogueRounds).toBe("10");
    expect(saveForm(form).maxBotDialogueRounds).toBe(10);
  });

  test("loads legacy modes with a ten-round fallback", () => {
    const mode = storedMode();
    delete mode.maxBotDialogueRounds;
    const form = createSubstituteModeFormState(mode, [testBot]);
    expect(form.maxBotDialogueRounds).toBe("10");
    expect(saveForm(form).maxBotDialogueRounds).toBe(10);
  });

  test.each([1, 10, 100])("loads and saves %s configured rounds", (rounds) => {
    const mode = { ...storedMode(), maxBotDialogueRounds: rounds };
    const form = createSubstituteModeFormState(mode, [testBot]);
    expect(form.maxBotDialogueRounds).toBe(String(rounds));
    expect(saveForm(form).maxBotDialogueRounds).toBe(rounds);
  });

  test.each(["", " ", "0", "101", "1.5", "not-a-number", "Infinity"])(
    "rejects invalid rounds %j",
    (rounds) => {
      expect(() => saveForm({ ...validForm(), maxBotDialogueRounds: rounds })).toThrow(
        "机器人最大对话轮次必须是 1 到 100 的整数",
      );
    },
  );

  test.each(["", "自定义回答", "  保留格式\n", "仅回答工作相关问题，避免代替用户做承诺"])(
    "preserves the stored custom prompt %j without migration",
    (prompt) => {
      const mode = { ...storedMode(), customPrompt: prompt };
      const form = createSubstituteModeFormState(mode, [testBot]);
      expect(form.customPrompt).toBe(prompt);
      expect(saveForm(form).customPrompt).toBe(prompt);
    },
  );
});

describe("createSubstituteModeFormState", () => {
  test("round trips delete independently of archive and keeps shared days", () => {
    const saved = saveForm({
      ...validForm(),
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: "0",
    });
    expect(saved).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
      autoArchiveDays: 0,
    });
    expect(createSubstituteModeFormState({ ...storedMode(), ...saved }, [testBot])).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
    });
  });
  test("rejects simultaneous retention actions", () => {
    expect(() =>
      saveForm({
        ...validForm(),
        autoArchiveAgent: true,
        autoDeleteAgent: true,
      }),
    ).toThrow("互斥");
  });
  test("sends default archive days for a new channel", () => {
    expect(saveForm(validForm())).toHaveProperty("autoArchiveDays", 1);
  });

  test("omits untouched archive days when editing a channel", () => {
    const mode = storedMode();
    expect(
      buildSubstituteModeInput({ form: validForm(), selectedBot: testBot, mode }),
    ).not.toHaveProperty("autoArchiveDays");
  });

  test.each([0, 1, 7])(
    "sends explicitly edited retention days %s and clears legacy category archive",
    (days) => {
      const mode = { ...storedMode(), groupCategoryAutoArchiveAgent: true };
      const form = {
        ...validForm(),
        autoArchiveDays: String(days),
        autoArchiveAgent: false,
      };
      expect(
        buildSubstituteModeInput({ form, selectedBot: testBot, mode, archiveEdited: true }),
      ).toMatchObject({
        autoArchiveDays: days,
        autoArchiveAgent: false,
        groupCategoryAutoArchiveAgent: false,
      });
    },
  );

  test.each(["", "-1", "1.5", "Infinity"])("rejects invalid archive days %j", (autoArchiveDays) => {
    expect(() => saveForm({ ...validForm(), autoArchiveDays })).toThrow("归档 / 删除时间");
  });

  test("uses the substitute mode defaults for new modes", () => {
    const form = createSubstituteModeFormState(null, []);
    expect(form.delaySeconds).toBe(String(DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS));
    expect(form.delaySeconds).toBe("600");
    expect(form.customPrompt).toBe(DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT);
    expect(form.privatePreviousMessageCount).toBe(
      String(DEFAULT_LARK_SUBSTITUTE_PRIVATE_PREVIOUS_MESSAGE_COUNT),
    );
    expect(form.groupPreviousMessageCount).toBe(
      String(DEFAULT_LARK_SUBSTITUTE_GROUP_PREVIOUS_MESSAGE_COUNT),
    );
    expect(form.groupFollowingMessageCount).toBe(
      String(DEFAULT_LARK_SUBSTITUTE_GROUP_FOLLOWING_MESSAGE_COUNT),
    );
    expect(form.autoArchiveAgent).toBe(false);
    expect(form.groupScanEnabled).toBe(true);
    expect(form.groupScanExcludeRecentMinutes).toBe(
      String(DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_EXCLUDE_RECENT_MINUTES),
    );
    expect(form.groupScanExcludeRecentMinutes).toBe("10");
    expect(form.privateScanExcludeRecentMinutes).toBe(
      String(DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES),
    );
    expect(form.privateScanExcludeRecentMinutes).toBe("10");
    expect(form.weekdays).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("persists two-layer audience lists and clears legacy flat lists", () => {
    const form = createSubstituteModeFormState(null, []);
    form.name = "研发替身";
    form.botId = "bot-1";
    form.provider = "aiden_codex";
    form.model = "gpt-5.6";
    form.cwd = "/repo";
    form.autoArchiveAgent = true;
    form.audienceAllowRuleGroups = [
      {
        id: "allow",
        conversationRules: [{ id: "private", type: "private" }],
        userRules: [
          {
            id: "email",
            type: "user_email",
            email: "user@example.com",
            openId: null,
            name: null,
          },
        ],
      },
    ];
    form.audienceDenyRuleGroups = [
      {
        id: "deny",
        conversationRules: [{ id: "group-ai", type: "group_ai_category", description: "闲聊群" }],
        userRules: [{ id: "all-users", type: "all_users" }],
      },
    ];
    form.messageAllowlist = [{ id: "question-allow", type: "ai", description: "研发问题" }];
    form.messageDenylist = [{ id: "question-deny", type: "ai", description: "人事问题" }];
    const selectedBot = {
      id: "bot-1",
      appId: "cli_test",
    } as LarkChannelBotStatus;

    const input = buildSubstituteModeInput({
      form,
      selectedBot,
    });

    expect(input.audienceAllowRuleGroups).toEqual(form.audienceAllowRuleGroups);
    expect(input.audienceDenyRuleGroups).toEqual(form.audienceDenyRuleGroups);
    expect(input.audienceAllowlist).toEqual([]);
    expect(input.audienceDenylist).toEqual([]);
    expect(input.messageAllowlist).toEqual([
      { id: "question-allow", type: "ai", description: "研发问题" },
    ]);
    expect(input.messageDenylist).toEqual([
      { id: "question-deny", type: "ai", description: "人事问题" },
    ]);
    expect(input.autoArchiveAgent).toBe(true);
    expect(input.messageContext).toEqual({
      privatePreviousMessageCount: 10,
      groupPreviousMessageCount: 10,
      groupFollowingMessageCount: 10,
    });
    expect(input.groupScan).toEqual({
      enabled: true,
      intervalMinutes: 30,
      lookbackMinutes: 60,
      excludeRecentMinutes: 10,
    });
    expect(input.allowlist).toEqual([]);
    expect(input.denylist).toEqual([]);
  });

  test("allows an empty Project so the editor can create one from the mode name", () => {
    const form = createSubstituteModeFormState(null, []);
    form.name = "研发替身";
    form.botId = "bot-1";
    form.provider = "aiden_codex";
    form.model = "gpt-5.6";
    form.cwd = "";

    const input = buildSubstituteModeInput({
      form,
      selectedBot: { id: "bot-1", appId: "cli_test" } as LarkChannelBotStatus,
    });

    expect(input.target.cwd).toBe("");
  });
});
