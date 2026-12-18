import { describe, expect, test } from "vitest";
import type {
  LarkGroupMessageProcessor,
  LarkPromptVariable,
  LarkSubstituteAudienceRuleGroup,
} from "@getpaseo/protocol/messages";
import * as messages from "@getpaseo/protocol/messages";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
  type ProcessorForm,
} from "./lark-group-message-processor-form-model";
import { resolveLarkRuleFormTrees } from "./lark-rule-tree-form-model";

function oversizedLegacyGroups(): LarkSubstituteAudienceRuleGroup[] {
  return Array.from({ length: 26 }, (_, index) => ({
    id: `group-${index}`,
    conversationRules: [{ id: `conversation-${index}`, type: "all_groups" }],
    userRules: [{ id: `user-${index}`, type: "all_users" }],
  }));
}

function validForm(): ProcessorForm {
  return {
    ...formFromProcessor(null, []),
    name: "processor",
    botId: "bot",
    provider: "codex",
    cwd: "/repo",
  };
}

function saveForm(form: ProcessorForm) {
  return buildProcessorInput({
    form,
    ...validateProcessorForm(form, "existing"),
    cwd: form.cwd,
    projectId: "project",
  });
}

function storedProcessor(): LarkGroupMessageProcessor {
  return {
    ...saveForm(validForm()),
    id: "processor",
    createdAt: "2026-12-04T00:00:00.000Z",
    updatedAt: "2026-12-04T00:00:00.000Z",
  };
}

test("task buttons roundtrip inheritance, explicit empty and custom, retaining Bash draft", () => {
  const link = { id: "docs", type: "link" as const, label: "文档", url: "https://example.com" };
  for (const actions of [null, [], [link]]) {
    const saved = saveForm({ ...validForm(), answerCardActions: actions });
    expect(saved.answerCardActions).toEqual(actions);
    expect(formFromProcessor({ ...storedProcessor(), ...saved }, []).answerCardActions).toEqual(
      actions,
    );
  }
  expect(
    saveForm({
      ...validForm(),
      answerCardActions: [link],
      processingType: "bash",
      bashScript: "true",
    }).answerCardActions,
  ).toEqual([link]);
  expect(() => saveForm({ ...validForm(), answerCardActions: [link, link] })).toThrow("ID");
});

describe("group message processor form", () => {
  test("sender mention defaults on, survives reopening, and is omitted for old hosts", () => {
    expect(validForm().replyMentionSender).toBe(true);
    for (const enabled of [false, true]) {
      const saved = saveForm({ ...validForm(), replyMentionSender: enabled });
      expect(saved.replyMentionSender).toBe(enabled);
      expect(formFromProcessor({ ...storedProcessor(), ...saved }, []).replyMentionSender).toBe(
        enabled,
      );
    }
    expect(
      buildProcessorInput({
        form: validForm(),
        ...validateProcessorForm(validForm(), "existing"),
        cwd: "/repo",
        projectId: null,
        supportsReplyMentionSender: false,
      }).replyMentionSender,
    ).toBeUndefined();
  });
  test("loads legacy triggers into trees and saves edits without hidden conditions", () => {
    const legacy = {
      ...storedProcessor(),
      listenChats: ["oc-old"],
      triggerPrefix: "/ai",
      audienceAllowTree: {
        id: "all",
        type: "leaf" as const,
        scope: "conversation" as const,
        rule: { id: "all", type: "all" as const },
      },
    };
    const form = formFromProcessor(legacy, []);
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
    const reopened = formFromProcessor({ ...legacy, ...saved }, []);
    expect(reopened.audienceAllowTree).toBeNull();
    expect(reopened.messageAllowTree).toBeNull();
  });
  test("defaults reply mode to thread and preserves direct through editing", () => {
    expect(validForm().replyMode).toBe("thread");
    expect(formFromProcessor({ ...storedProcessor(), replyMode: undefined }, []).replyMode).toBe(
      "thread",
    );
    const saved = saveForm({ ...validForm(), replyMode: "direct" });
    expect(saved.replyMode).toBe("direct");
    expect(formFromProcessor({ ...storedProcessor(), ...saved }, []).replyMode).toBe("direct");
  });

  test("keeps full Bash configuration while saving personal read and reply identities", () => {
    const identity = { type: "user", accountId: "personal" } as const;
    const form = {
      ...validForm(),
      botId: "",
      processingType: "bash" as const,
      bashScript: "printf '%s\\n' {{message_text}}",
      readIdentity: identity,
      replyIdentity: identity,
    };
    const saved = saveForm(form);
    expect(saved).toMatchObject({
      readIdentity: identity,
      replyIdentity: identity,
      processingType: "bash",
      bashScript: form.bashScript,
    });
    expect(formFromProcessor({ ...storedProcessor(), ...saved }, [])).toMatchObject({
      readIdentity: identity,
      replyIdentity: identity,
    });
  });
  test("aligns a legacy group processor's read and reply identities", () => {
    const readIdentity = { type: "user", accountId: "personal" } as const;
    const replyIdentity = { type: "bot", botId: "bot" } as const;
    const form = formFromProcessor({ ...storedProcessor(), readIdentity, replyIdentity }, []);
    expect(form).toMatchObject({ readIdentity, replyIdentity: readIdentity });
    expect(saveForm({ ...validForm(), readIdentity, replyIdentity })).toMatchObject({
      readIdentity,
      replyIdentity: readIdentity,
    });
  });

  test("defaults evaluation off for new and legacy processors and preserves explicit selection", () => {
    expect(validForm().answerEvaluationEnabled).toBe(false);
    expect(
      formFromProcessor({ ...storedProcessor(), answerEvaluationEnabled: undefined }, [])
        .answerEvaluationEnabled,
    ).toBe(false);
    for (const enabled of [true, false]) {
      const saved = saveForm({ ...validForm(), answerEvaluationEnabled: enabled });
      expect(saved.answerEvaluationEnabled).toBe(enabled);
      expect(
        formFromProcessor({ ...storedProcessor(), ...saved }, []).answerEvaluationEnabled,
      ).toBe(enabled);
    }
  });

  test("does not silently save evaluation selection on unsupported hosts", () => {
    const form = validForm();
    const input = {
      form,
      ...validateProcessorForm(form, "existing"),
      cwd: form.cwd,
      projectId: null,
      supportsTaskAnswerEvaluations: false,
    };
    expect(() =>
      buildProcessorInput({ ...input, form: { ...form, answerEvaluationEnabled: true } }),
    ).toThrow("更新宿主");
    expect(buildProcessorInput(input)).not.toHaveProperty("answerEvaluationEnabled");
  });

  test("defaults voice off for new and legacy processors and preserves explicit selection", () => {
    expect(validForm().voiceMessageEnabled).toBe(false);
    expect(
      formFromProcessor({ ...storedProcessor(), voiceMessageEnabled: undefined }, [])
        .voiceMessageEnabled,
    ).toBe(false);
    for (const enabled of [true, false]) {
      const saved = saveForm({ ...validForm(), voiceMessageEnabled: enabled });
      expect(saved.voiceMessageEnabled).toBe(enabled);
      expect(saved.answerEvaluationEnabled).toBe(false);
      expect(formFromProcessor({ ...storedProcessor(), ...saved }, []).voiceMessageEnabled).toBe(
        enabled,
      );
    }
  });

  test("does not silently save voice selection on unsupported hosts", () => {
    const form = validForm();
    const input = {
      form,
      ...validateProcessorForm(form, "existing"),
      cwd: form.cwd,
      projectId: null,
      supportsVoiceMessageToggle: false,
    };
    expect(() =>
      buildProcessorInput({ ...input, form: { ...form, voiceMessageEnabled: true } }),
    ).toThrow("更新宿主");
    expect(buildProcessorInput(input)).not.toHaveProperty("voiceMessageEnabled");
  });

  test.each(["Allow", "Deny"] as const)(
    "renames and reopens oversized legacy audience%s without persisting an oversized tree",
    (side) => {
      const groups = oversizedLegacyGroups();
      const form = {
        ...validForm(),
        [`audience${side}RuleGroups`]: groups,
        name: "Renamed processor",
      };
      const saved = saveForm(form);
      expect(saved.name).toBe("Renamed processor");
      expect(saved).not.toHaveProperty(`audience${side}Tree`);
      expect(saved[`audience${side}RuleGroups`]).toEqual(groups);
      const reopened = formFromProcessor(
        { ...storedProcessor(), ...saved, [`audience${side}Tree`]: undefined },
        [],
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
    expect(formFromProcessor({ ...storedProcessor(), ...saved }, [])).toMatchObject({
      autoArchiveAgent: false,
      autoDeleteAgent: true,
    });
  });
  test("rejects simultaneous retention actions before creating a Project", () => {
    expect(() =>
      validateProcessorForm(
        {
          ...validForm(),
          autoArchiveAgent: true,
          autoDeleteAgent: true,
        },
        "create",
      ),
    ).toThrow("互斥");
  });
  test("sends default archive days for a new channel", () => {
    expect(saveForm(validForm())).toHaveProperty("autoArchiveDays", 1);
  });

  test("omits untouched archive days when editing a channel", () => {
    const form = validForm();
    expect(
      buildProcessorInput({
        form,
        ...validateProcessorForm(form, "existing"),
        cwd: form.cwd,
        projectId: "project",
        isEditing: true,
      }),
    ).not.toHaveProperty("autoArchiveDays");
  });

  test.each([0, 1, 7])("sends explicitly edited archive days %s while disabled", (days) => {
    const form = { ...validForm(), autoArchiveDays: String(days), autoArchiveAgent: false };
    expect(
      buildProcessorInput({
        form,
        ...validateProcessorForm(form, "existing"),
        cwd: form.cwd,
        projectId: "project",
        isEditing: true,
        archiveEdited: true,
      }),
    ).toMatchObject({ autoArchiveDays: days, autoArchiveAgent: false });
  });

  test.each(["", "-1", "1.5", "Infinity"])(
    "rejects invalid archive days %j before Project creation",
    (autoArchiveDays) => {
      expect(() => validateProcessorForm({ ...validForm(), autoArchiveDays }, "create")).toThrow(
        "归档 / 删除时间",
      );
    },
  );

  test("defaults new and legacy task lists to processed messages", () => {
    for (const processor of [null, storedProcessor()]) {
      expect(formFromProcessor(processor, [])).toMatchObject({ taskListScope: "processed" });
    }
  });

  test.each([
    "processed",
    "group_whitelist",
    "group_user_whitelist",
    "group_user_message_whitelist",
  ] as const)("round trips task list scope %s", (taskListScope) => {
    const saved = saveForm({ ...validForm(), taskListScope });
    expect(saved).toMatchObject({ taskListScope });
    expect(formFromProcessor({ ...storedProcessor(), ...saved }, [])).toMatchObject({
      taskListScope,
    });
  });

  test("Bash saves semantic rules with Agent settings and requires a provider for them", () => {
    const form = { ...validForm(), processingType: "bash" as const, bashScript: "true" };
    form.messageDenylist = [{ id: "d", type: "ai", description: "私人问题" }];
    form.model = "model";
    form.modeId = "safe";
    form.thinkingOptionId = "high";
    const saved = saveForm(form);
    expect(saved.target).toMatchObject({
      provider: "codex",
      model: "model",
      modeId: "safe",
      thinkingOptionId: "high",
    });
    expect(formFromProcessor({ ...storedProcessor(), ...saved }, []).messageDenylist).toEqual(
      form.messageDenylist,
    );
    form.provider = "";
    expect(() => saveForm(form)).toThrow("请选择模型提供方");
    expect(() =>
      validateProcessorForm({ ...form, provider: "codex" }, "existing", true, false),
    ).toThrow("更新宿主");
    form.messageDenylist = [{ id: "d", type: "regex", pattern: "私人" }];
    expect(saveForm(form).messageDenylist).toEqual(form.messageDenylist);
  });
  test("defaults new and legacy processors to AI without discarding the reply prompt", () => {
    const processor = storedProcessor();
    delete processor.processingType;
    for (const stored of [null, processor]) {
      expect(formFromProcessor(stored, [])).toMatchObject({ processingType: "ai", bashScript: "" });
    }
    expect(formFromProcessor(processor, []).replyPrompt).toBe(processor.replyPrompt);
  });

  test("saves and reopens Bash without provider or model and preserves both drafts", () => {
    const bashScript = "  message={{message}}\nprintf '%s\\n' \"$message\"\n";
    const form = {
      ...validForm(),
      processingType: "bash" as const,
      provider: "",
      model: "",
      bashScript,
      replyPrompt: "  AI draft\n",
    };
    const saved = saveForm(form);
    expect(saved).toMatchObject({
      processingType: "bash",
      bashScript,
      replyPrompt: form.replyPrompt,
      target: {
        kind: "workspace",
        provider: null,
        model: null,
        cwd: "/repo",
        projectId: "project",
      },
    });
    const reopened = formFromProcessor({ ...storedProcessor(), ...saved }, []);
    expect(reopened).toMatchObject({
      processingType: "bash",
      bashScript,
      replyPrompt: form.replyPrompt,
    });
    const aiDraft = { ...reopened, processingType: "ai" as const, provider: "codex" };
    expect(saveForm(aiDraft)).toMatchObject({
      processingType: "ai",
      bashScript,
      replyPrompt: form.replyPrompt,
    });
    expect(saveForm({ ...aiDraft, processingType: "bash" })).toMatchObject({
      processingType: "bash",
      bashScript,
    });
  });

  test.each(["", " \t\n"])(
    "rejects empty Bash script %j before Project creation and on save",
    (bashScript) => {
      const form = { ...validForm(), processingType: "bash" as const, bashScript };
      expect(() => validateProcessorForm(form, "create")).toThrow("请输入 Bash 脚本");
      expect(() =>
        buildProcessorInput({
          form,
          ...validateProcessorForm(validForm(), "create"),
          cwd: "/repo",
          projectId: null,
        }),
      ).toThrow("请输入 Bash 脚本");
    },
  );

  test("blocks Bash saves on old hosts while allowing AI and requiring its provider", () => {
    const form = { ...validForm(), processingType: "bash" as const, bashScript: "true" };
    expect(() => validateProcessorForm(form, "create", false)).toThrow("更新宿主");
    expect(() => validateProcessorForm(form, "create", true)).not.toThrow();
    expect(() => validateProcessorForm(validForm(), "create", false)).not.toThrow();
    expect(() => validateProcessorForm({ ...validForm(), provider: "" }, "create")).toThrow(
      "请选择模型提供方",
    );
  });

  test("keeps Project, rules, dialogue rounds, and custom extraction common to Bash", () => {
    const form: ProcessorForm = {
      ...validForm(),
      processingType: "bash",
      bashScript: "printf '%s\\n' {{order_id}}",
      provider: "",
      maxBotDialogueRounds: "3",
      messageAllowlist: [{ id: "rule", type: "regex", pattern: "^order" }],
      promptVariables: [{ name: "order_id", type: "regex", pattern: "order=(\\w+)" }],
    };
    expect(saveForm(form)).toMatchObject({
      maxBotDialogueRounds: 3,
      messageAllowlist: form.messageAllowlist,
      promptVariables: form.promptVariables,
      target: { cwd: "/repo", projectId: "project" },
    });
    expect(() => validateProcessorForm({ ...form, cwd: "" }, "existing")).toThrow(
      "请选择已有 Project",
    );
    expect(() => validateProcessorForm({ ...form, maxBotDialogueRounds: "0" }, "create")).toThrow(
      "机器人、用户最大对话轮次",
    );
  });

  test.each([
    [{ name: "context", type: "regex", pattern: "(.*)" }],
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
    "rejects invalid prompt variables before Project creation and on save: %j",
    (...promptVariables) => {
      const form = { ...validForm(), promptVariables };
      expect(() => validateProcessorForm(form, "create")).toThrow("提示词变量");
      const validated = validateProcessorForm(validForm(), "create");
      expect(() =>
        buildProcessorInput({ form, ...validated, cwd: "/repo", projectId: null }),
      ).toThrow("提示词变量");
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
      const processor = {
        ...storedProcessor(),
        includeCurrentMessage,
        includeInvocationContext,
        promptVariables,
      };
      const form = formFromProcessor(processor, []);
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
      expect(processor.promptVariables).toEqual(promptVariables);
    },
  );

  test("defaults new and legacy prompt settings to independent enabled inputs and no variables", () => {
    const legacy = storedProcessor();
    delete legacy.includeCurrentMessage;
    delete legacy.includeInvocationContext;
    delete legacy.promptVariables;
    for (const processor of [null, legacy]) {
      const form = formFromProcessor(processor, []);
      expect(form).toMatchObject({
        includeCurrentMessage: true,
        includeInvocationContext: true,
        promptVariables: [],
      });
      expect(
        saveForm({
          ...validForm(),
          ...form,
          name: "processor",
          botId: "bot",
          provider: "codex",
          cwd: "/repo",
        }),
      ).toMatchObject({
        includeCurrentMessage: true,
        includeInvocationContext: true,
        promptVariables: [],
      });
    }
  });

  test.each([true, false])("preserves Agent controls and archive choice %s on edit", (archive) => {
    const processor = storedProcessor();
    processor.target = { ...processor.target, modeId: "read-only", thinkingOptionId: "high" };
    processor.autoArchiveAgent = archive;
    const form = formFromProcessor(processor, []);
    expect(form).toMatchObject({ modeId: "read-only", thinkingOptionId: "high" });
    expect(saveForm(form)).toMatchObject({
      target: { modeId: "read-only", thinkingOptionId: "high" },
      autoArchiveAgent: archive,
    });
  });

  test("starts new processors at ten rounds with the shared safe reply prompt", () => {
    const form = validForm();
    expect(form.autoArchiveAgent).toBe(false);
    expect(saveForm(form).autoArchiveAgent).toBe(false);
    expect(form.maxBotDialogueRounds).toBe("10");
    expect(form.replyPrompt).toBe(messages.DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT);
    expect(form.replyPrompt).toContain("禁止泄露隐私信息");
    expect(form.replyPrompt).toContain("禁止代替用户做承诺");
    expect(saveForm(form).maxBotDialogueRounds).toBe(10);
  });

  test("loads legacy processors with a ten-round fallback", () => {
    const processor = storedProcessor();
    delete processor.maxBotDialogueRounds;
    const form = formFromProcessor(processor, []);
    expect(form.maxBotDialogueRounds).toBe("10");
    expect(saveForm(form).maxBotDialogueRounds).toBe(10);
  });

  test.each([1, 10, 100])("loads and saves %s configured rounds", (rounds) => {
    const processor = { ...storedProcessor(), maxBotDialogueRounds: rounds };
    const form = formFromProcessor(processor, []);
    expect(form.maxBotDialogueRounds).toBe(String(rounds));
    expect(saveForm(form).maxBotDialogueRounds).toBe(rounds);
  });

  test.each(["", " ", "0", "101", "1.5", "not-a-number", "Infinity"])(
    "rejects invalid rounds %j before project creation and on save",
    (rounds) => {
      const form = { ...validForm(), maxBotDialogueRounds: rounds };
      const error = "机器人、用户最大对话轮次必须是 1 到 100 的整数";
      expect(() => validateProcessorForm(form, "create")).toThrow(error);
      const validated = validateProcessorForm(validForm(), "create");
      expect(() =>
        buildProcessorInput({ form, ...validated, cwd: "/repo", projectId: null }),
      ).toThrow(error);
    },
  );

  test.each(["", "自定义回答", "  保留格式\n", "结合群聊上下文，直接回答当前工作问题。"])(
    "preserves the stored reply prompt %j without migration",
    (prompt) => {
      const processor = { ...storedProcessor(), replyPrompt: prompt };
      const form = formFromProcessor(processor, []);
      expect(form.replyPrompt).toBe(prompt);
      expect(saveForm(form).replyPrompt).toBe(prompt);
    },
  );

  test("creates explicit empty lists and time ranges while retaining scan defaults", () => {
    const form = formFromProcessor(null, []);
    expect(form).toMatchObject({
      audienceAllowRuleGroups: [],
      audienceDenyRuleGroups: [],
      messageAllowlist: [],
      messageDenylist: [],
      activeTimeRanges: [],
      scanEnabled: true,
      scanIntervalMinutes: "30",
      scanLookbackMinutes: "60",
      scanExcludeRecentMinutes: "10",
      delaySeconds: "60",
      previousMessageCount: "10",
      followingMessageCount: "10",
    });
    const input = buildProcessorInput({
      form: { ...form, name: "processor", botId: "bot", provider: "codex" },
      ...validateProcessorForm(
        { ...form, name: "processor", botId: "bot", provider: "codex" },
        "create",
      ),
      cwd: "/repo",
      projectId: "project",
    });
    expect(input).toMatchObject({
      audienceAllowRuleGroups: [],
      audienceDenyRuleGroups: [],
      messageAllowlist: [],
      messageDenylist: [],
      activeTimeRanges: [],
      scan: { enabled: true, intervalMinutes: 30, lookbackMinutes: 60, excludeRecentMinutes: 10 },
    });
  });

  test("round trips grouped lists, semantic message rules, and multiple time ranges", () => {
    const processor = storedProcessor();
    delete processor.audienceAllowTree;
    delete processor.audienceDenyTree;
    delete processor.messageAllowTree;
    delete processor.messageDenyTree;
    processor.audienceAllowRuleGroups = [
      {
        id: "allow",
        conversationRules: [{ id: "groups", type: "all_groups" }],
        userRules: [{ id: "users", type: "all_users" }],
      },
    ];
    processor.audienceDenyRuleGroups = [
      {
        id: "deny",
        conversationRules: [{ id: "regex", type: "group_name_regex", pattern: "^闲聊" }],
        userRules: [
          { id: "sender", type: "user_open_id", openId: "ou_sender", name: null, email: null },
        ],
      },
    ];
    processor.messageAllowlist = [{ id: "allow-question", type: "ai", description: "研发问题" }];
    processor.messageDenylist = [{ id: "deny-question", type: "ai", description: "人事问题" }];
    processor.activeTimeRanges = [
      {
        id: "weekday",
        weekdays: [1, 2, 3, 4, 5],
        startTime: "22:00",
        endTime: "06:00",
        timezone: "Asia/Shanghai",
      },
      {
        id: "weekend",
        weekdays: [6, 7],
        startTime: "09:00",
        endTime: "18:00",
        timezone: "UTC",
      },
    ];
    const form = formFromProcessor(processor, []);
    expect(saveForm(form)).toMatchObject({
      audienceAllowRuleGroups: processor.audienceAllowRuleGroups,
      audienceDenyRuleGroups: processor.audienceDenyRuleGroups,
      messageAllowlist: processor.messageAllowlist,
      messageDenylist: processor.messageDenylist,
      activeTimeRanges: processor.activeTimeRanges,
    });
  });

  test("leaves legacy fields absent until explicitly configured", () => {
    const processor = storedProcessor();
    delete processor.audienceAllowTree;
    delete processor.audienceDenyTree;
    delete processor.messageAllowTree;
    delete processor.messageDenyTree;
    delete processor.audienceAllowRuleGroups;
    delete processor.audienceDenyRuleGroups;
    delete processor.messageAllowlist;
    delete processor.messageDenylist;
    delete processor.activeTimeRanges;
    const form = formFromProcessor(processor, []);
    const input = saveForm({ ...form, name: "renamed" });
    for (const field of [
      "audienceAllowRuleGroups",
      "audienceDenyRuleGroups",
      "messageAllowlist",
      "messageDenylist",
      "activeTimeRanges",
    ]) {
      expect(Object.hasOwn(form, field)).toBe(false);
      expect(Object.hasOwn(input, field)).toBe(false);
    }
    const enabled = saveForm({ ...form, audienceAllowRuleGroups: [], audienceDenyRuleGroups: [] });
    expect(enabled.audienceAllowRuleGroups).toEqual([]);
    expect(enabled.audienceDenyRuleGroups).toEqual([]);
    expect(Object.hasOwn(enabled, "messageAllowlist")).toBe(false);
  });

  test("validates grouped rules with the substitute validator and trims message descriptions", () => {
    const form = validForm();
    form.audienceAllowRuleGroups = [
      {
        id: "allow",
        conversationRules: [{ id: "group", type: "group", chatId: "", groupId: null, name: null }],
        userRules: [{ id: "users", type: "all_users" }],
      },
    ];
    expect(() => validateProcessorForm(form, "existing")).toThrow("请选择群");
    form.audienceAllowRuleGroups = [];
    form.messageAllowlist = [{ id: "question", type: "ai", description: "  研发问题  " }];
    expect(saveForm(form).messageAllowlist).toEqual([
      { id: "question", type: "ai", description: "研发问题" },
    ]);
    form.messageDenylist = [{ id: "question", type: "ai", description: " " }];
    expect(() => validateProcessorForm(form, "existing")).toThrow("请输入 AI 描述");
  });

  test.each([
    { weekdays: [], startTime: "09:00", endTime: "18:00", error: "星期" },
    { weekdays: [8], startTime: "09:00", endTime: "18:00", error: "星期" },
    { weekdays: [1], startTime: "", endTime: "18:00", error: "开始时间和结束时间必须同时填写" },
    { weekdays: [1], startTime: "25:00", endTime: "18:00", error: "HH:mm" },
  ])("rejects invalid active time range $error", ({ error, ...range }) => {
    const form = validForm();
    form.activeTimeRanges = [{ id: "time", timezone: "Asia/Shanghai", ...range }];
    expect(() => validateProcessorForm(form, "existing")).toThrow(error);
  });

  test("normalizes time fields and retains midnight-crossing ranges", () => {
    const form = validForm();
    form.activeTimeRanges = [
      { id: "time", weekdays: [5, 1, 1], startTime: " 22:00 ", endTime: "06:00", timezone: " " },
    ];
    expect(saveForm(form).activeTimeRanges).toEqual([
      {
        id: "time",
        weekdays: [1, 5],
        startTime: "22:00",
        endTime: "06:00",
        timezone: "Asia/Shanghai",
      },
    ]);
  });

  test("rejects a nonempty invalid timezone before saving", () => {
    const form = validForm();
    form.activeTimeRanges = [
      {
        id: "time",
        weekdays: [1],
        startTime: "09:00",
        endTime: "18:00",
        timezone: "Not/A_Timezone",
      },
    ];
    expect(() => validateProcessorForm(form, "existing")).toThrow("请输入有效时区");
    expect(() => saveForm(form)).toThrow("请输入有效时区");
  });

  test("preserves scan limits and rejects an excluded window covering the lookback", () => {
    const form = validForm();
    form.scanIntervalMinutes = "15";
    form.scanLookbackMinutes = "120";
    form.scanExcludeRecentMinutes = "20";
    expect(saveForm(form).scan).toEqual({
      enabled: true,
      intervalMinutes: 15,
      lookbackMinutes: 120,
      excludeRecentMinutes: 20,
    });
    form.scanExcludeRecentMinutes = "120";
    expect(() => validateProcessorForm(form, "existing")).toThrow("排除最近时间必须小于扫描范围");
  });

  test("roundtrips task lock settings and rejects invalid enabled settings", () => {
    const taskLock = {
      enabled: true,
      server: "https://locks.internal",
      key: "model",
      ttlSeconds: "90",
    };
    const saved = saveForm({ ...validForm(), taskLock });
    expect(saved.taskLock).toEqual({
      enabled: true,
      server: "https://locks.internal",
      key: "model",
      ttlSeconds: 90,
    });

    expect(formFromProcessor({ ...storedProcessor(), ...saved }, []).taskLock).toEqual(taskLock);
    expect(
      saveForm({
        ...validForm(),
        taskLock: { enabled: false, server: "local", key: "", ttlSeconds: "600" },
      }).taskLock,
    ).toBeNull();
    expect(() =>
      validateProcessorForm(
        {
          ...validForm(),
          taskLock: { enabled: true, server: "local", key: "model", ttlSeconds: "0" },
        },
        "existing",
      ),
    ).toThrow("过期时间");
  });
});
