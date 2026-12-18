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
  type LarkSubstituteAudienceRuleGroup,
} from "@getpaseo/protocol/messages";
import {
  buildSubstituteModeInput,
  createSubstituteModeFormState,
  type LarkSubstituteModeFormState,
} from "./lark-substitute-mode-form-model";
import { resolveLarkRuleFormTrees } from "./lark-rule-tree-form-model";

function oversizedLegacyGroups(): LarkSubstituteAudienceRuleGroup[] {
  return Array.from({ length: 26 }, (_, index) => ({
    id: `group-${index}`,
    conversationRules: [{ id: `conversation-${index}`, type: "all_groups" }],
    userRules: [{ id: `user-${index}`, type: "all_users" }],
  }));
}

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

test("task buttons roundtrip inheritance, explicit empty and custom, with semantic validation", () => {
  const link = { id: "docs", type: "link" as const, label: "文档", url: "https://example.com" };
  for (const actions of [null, [], [link]]) {
    const saved = saveForm({ ...validForm(), answerCardActions: actions });
    expect(saved.answerCardActions).toEqual(actions);
    expect(
      createSubstituteModeFormState({ ...storedMode(), ...saved }, [testBot]).answerCardActions,
    ).toEqual(actions);
  }
  expect(() => saveForm({ ...validForm(), answerCardActions: [link, link] })).toThrow("ID");
  expect(() =>
    buildSubstituteModeInput({
      form: { ...validForm(), answerCardActions: [] },
      selectedBot: testBot,
      supportsTaskAnswerCardActions: false,
    }),
  ).toThrow("更新主机");
});

describe("substitute dialogue limits and editable prompts", () => {
  test("sender mention defaults on, survives reopening, and is omitted for old hosts", () => {
    expect(validForm().replyMentionSender).toBe(true);
    for (const enabled of [false, true]) {
      const saved = saveForm({ ...validForm(), replyMentionSender: enabled });
      expect(saved.replyMentionSender).toBe(enabled);
      expect(
        createSubstituteModeFormState({ ...storedMode(), ...saved }, [testBot]).replyMentionSender,
      ).toBe(enabled);
    }
    expect(
      buildSubstituteModeInput({
        form: validForm(),
        selectedBot: testBot,
        supportsReplyMentionSender: false,
      }).replyMentionSender,
    ).toBeUndefined();
  });
  test("loads legacy triggers into trees and saves edits without hidden conditions", () => {
    const legacy = {
      ...storedMode(),
      listenChats: ["oc-old"],
      triggerPrefix: "/ai",
      audienceAllowTree: {
        id: "all",
        type: "leaf" as const,
        scope: "conversation" as const,
        rule: { id: "all", type: "all" as const },
      },
    };
    const form = createSubstituteModeFormState(legacy, [testBot]);
    expect(form.listenChats).toEqual([]);
    expect(form.triggerPrefix).toBe("");
    expect(JSON.stringify(form.audienceAllowTree)).toContain("oc-old");
    expect(JSON.stringify(form.messageAllowTree)).toContain("startswith");
    const saved = saveForm({ ...form, audienceAllowTree: null, messageAllowTree: null });
    expect(saved).toMatchObject({
      listenChats: [],
      triggerPrefix: "",
      audienceAllowTree: null,
      messageAllowTree: null,
    });
    const reopened = createSubstituteModeFormState({ ...legacy, ...saved }, [testBot]);
    expect(reopened.audienceAllowTree).toBeNull();
    expect(reopened.messageAllowTree).toBeNull();
  });
  test("defaults reply mode to thread and preserves explicit direct through editing", () => {
    expect(validForm().replyMode).toBe("thread");
    expect(
      createSubstituteModeFormState({ ...storedMode(), replyMode: undefined }, []).replyMode,
    ).toBe("thread");
    const saved = saveForm({ ...validForm(), replyMode: "direct" });
    expect(saved.replyMode).toBe("direct");
    expect(createSubstituteModeFormState({ ...storedMode(), ...saved }, []).replyMode).toBe(
      "direct",
    );
  });

  test("preserves personal read and bot reply identities when editing and saving", () => {
    const readIdentity = { type: "user", accountId: "personal" } as const;
    const replyIdentity = { type: "bot", botId: "bot" } as const;
    const saved = saveForm({
      ...validForm(),
      readIdentity,
      replyIdentity,
      replyChatBindings: [{ sourceChatId: "42", destinationChatId: "oc_group" }],
    });
    expect(saved).toMatchObject({
      readIdentity,
      replyIdentity,
      replyChatBindings: [],
    });
    expect(
      createSubstituteModeFormState({ ...storedMode(), readIdentity, replyIdentity }, [testBot]),
    ).toMatchObject({
      readIdentity,
      replyIdentity,
    });
  });
  test("personal substitute saves its full behavior without requiring a bot", () => {
    const identity = { type: "user", accountId: "personal" } as const;
    const saved = buildSubstituteModeInput({
      form: {
        ...validForm(),
        botId: null,
        readIdentity: identity,
        replyIdentity: identity,
        triggerPrefix: "",
      },
      selectedBot: null,
    });
    expect(saved).toMatchObject({
      botId: "",
      readIdentity: identity,
      replyIdentity: identity,
      delaySeconds: DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
      triggerPrefix: "",
    });
  });
  test("defaults evaluation off for new and legacy modes and preserves explicit selection", () => {
    expect(validForm().answerEvaluationEnabled).toBe(false);
    expect(
      createSubstituteModeFormState({ ...storedMode(), answerEvaluationEnabled: undefined }, [])
        .answerEvaluationEnabled,
    ).toBe(false);
    for (const enabled of [true, false]) {
      const saved = saveForm({ ...validForm(), answerEvaluationEnabled: enabled });
      expect(saved.answerEvaluationEnabled).toBe(enabled);
      expect(
        createSubstituteModeFormState({ ...storedMode(), ...saved }, []).answerEvaluationEnabled,
      ).toBe(enabled);
    }
  });

  test("does not silently save evaluation selection on unsupported hosts", () => {
    expect(() =>
      buildSubstituteModeInput({
        form: { ...validForm(), answerEvaluationEnabled: true },
        selectedBot: testBot,
        supportsTaskAnswerEvaluations: false,
      }),
    ).toThrow("更新宿主");
    expect(
      buildSubstituteModeInput({
        form: validForm(),
        selectedBot: testBot,
        supportsTaskAnswerEvaluations: false,
      }),
    ).not.toHaveProperty("answerEvaluationEnabled");
  });

  test("defaults voice off for new and legacy modes and preserves explicit selection", () => {
    expect(validForm().voiceMessageEnabled).toBe(false);
    expect(
      createSubstituteModeFormState({ ...storedMode(), voiceMessageEnabled: undefined }, [])
        .voiceMessageEnabled,
    ).toBe(false);
    for (const enabled of [true, false]) {
      const saved = saveForm({ ...validForm(), voiceMessageEnabled: enabled });
      expect(saved.voiceMessageEnabled).toBe(enabled);
      expect(saved.answerEvaluationEnabled).toBe(false);
      expect(
        createSubstituteModeFormState({ ...storedMode(), ...saved }, []).voiceMessageEnabled,
      ).toBe(enabled);
    }
  });

  test("does not silently save voice selection on unsupported hosts", () => {
    expect(() =>
      buildSubstituteModeInput({
        form: { ...validForm(), voiceMessageEnabled: true },
        selectedBot: testBot,
        supportsVoiceMessageToggle: false,
      }),
    ).toThrow("更新宿主");
    expect(
      buildSubstituteModeInput({
        form: validForm(),
        selectedBot: testBot,
        supportsVoiceMessageToggle: false,
      }),
    ).not.toHaveProperty("voiceMessageEnabled");
  });

  test.each(["Allow", "Deny"] as const)(
    "renames and reopens oversized legacy audience%s without persisting an oversized tree",
    (side) => {
      const groups = oversizedLegacyGroups();
      const form = {
        ...validForm(),
        [`audience${side}RuleGroups`]: groups,
        name: "Renamed substitute",
      };
      const saved = saveForm(form);
      expect(saved.name).toBe("Renamed substitute");
      expect(saved).not.toHaveProperty(`audience${side}Tree`);
      expect(saved[`audience${side}RuleGroups`]).toEqual(groups);
      const reopened = createSubstituteModeFormState(
        { ...storedMode(), ...saved, [`audience${side}Tree`]: undefined },
        [testBot],
      );
      expect(reopened[`audience${side}RuleGroups`]).toEqual(groups);
      expect(saveForm(reopened)).not.toHaveProperty(`audience${side}Tree`);
    },
  );

  test("rejects an explicitly edited oversized legacy audience tree", () => {
    const form = { ...validForm(), audienceAllowRuleGroups: oversizedLegacyGroups() };
    form.audienceAllowTree = resolveLarkRuleFormTrees(form).audienceAllowTree;
    expect(() => saveForm(form)).toThrow("128");
  });

  test("still rejects invalid legacy predicates when their migration exceeds the tree limit", () => {
    const groups = oversizedLegacyGroups();
    groups[25]!.userRules = [
      { id: "invalid", type: "user_name", name: "", openId: null, email: null },
    ];
    expect(() => saveForm({ ...validForm(), audienceAllowRuleGroups: groups })).toThrow("名称");
  });

  test("defaults new and legacy task lists to processed messages", () => {
    for (const mode of [null, storedMode()]) {
      expect(createSubstituteModeFormState(mode, [testBot])).toMatchObject({
        taskListScope: "processed",
      });
    }
  });

  test("saves and reopens nested trees and ignores obsolete invalid legacy leaves", () => {
    const form: LarkSubstituteModeFormState = {
      ...validForm(),
      audienceAllowTree: {
        id: "allow",
        type: "and",
        children: [
          {
            id: "conversation",
            type: "leaf",
            scope: "conversation",
            rule: { id: "c", type: "private" },
          },
          { id: "user", type: "leaf", scope: "user", rule: { id: "u", type: "all_users" } },
        ],
      },
      audienceDenyTree: null,
      messageAllowTree: {
        id: "message-or",
        type: "or",
        children: [
          {
            id: "message-leaf",
            type: "leaf",
            scope: "message",
            rule: { id: "m", type: "contains", value: " alert " },
          },
        ],
      },
      messageDenyTree: null,
      messageAllowlist: [{ id: "obsolete", type: "ai", description: "" }],
    };
    const saved = saveForm(form);
    expect(saved).toMatchObject({
      audienceAllowTree: form.audienceAllowTree,
      audienceDenyTree: null,
      messageDenyTree: null,
      messageAllowTree: { type: "or", children: [{ rule: { type: "contains", value: "alert" } }] },
    });
    const reopened = createSubstituteModeFormState({ ...storedMode(), ...saved }, [testBot]);
    expect(reopened.audienceAllowTree).toEqual(saved.audienceAllowTree);
    expect(reopened.messageAllowTree).toEqual(saved.messageAllowTree);
    expect(saveForm(reopened).messageAllowTree).toEqual(saved.messageAllowTree);
  });

  test("writes explicit tree fields when migrating legacy lists and blocks old hosts", () => {
    const form = validForm();
    form.audienceAllowRuleGroups = [
      {
        id: "legacy",
        conversationRules: [{ id: "c", type: "private" }],
        userRules: [{ id: "u", type: "all_users" }],
      },
    ];
    expect(saveForm(form)).toMatchObject({
      audienceAllowTree: {
        type: "or",
        children: [
          {
            type: "and",
            children: [
              { type: "or", children: [{ scope: "conversation" }] },
              { type: "or", children: [{ scope: "user" }] },
            ],
          },
        ],
      },
      audienceDenyTree: null,
      messageAllowTree: null,
      messageDenyTree: null,
    });
    expect(() =>
      buildSubstituteModeInput({ form, selectedBot: testBot, supportsRuleTrees: false }),
    ).toThrow("更新宿主");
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
        "机器人、用户最大对话轮次必须是 1 到 100 的整数",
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

  test("roundtrips task lock settings and clears them when disabled", () => {
    const taskLock = {
      enabled: true,
      server: "127.0.0.1:6767",
      key: "model",
      ttlSeconds: "120",
    };
    const saved = saveForm({ ...validForm(), taskLock });
    expect(saved.taskLock).toEqual({
      enabled: true,
      server: "127.0.0.1:6767",
      key: "model",
      ttlSeconds: 120,
    });

    const reopened = createSubstituteModeFormState({ ...storedMode(), ...saved }, [testBot]);
    expect(reopened.taskLock).toEqual(taskLock);
    expect(
      saveForm({
        ...validForm(),
        taskLock: { enabled: false, server: "local", key: "", ttlSeconds: "600" },
      }).taskLock,
    ).toBeNull();
    expect(() =>
      saveForm({
        ...validForm(),
        taskLock: { enabled: true, server: "local", key: " ", ttlSeconds: "600" },
      }),
    ).toThrow("限流 Key");
  });
});
