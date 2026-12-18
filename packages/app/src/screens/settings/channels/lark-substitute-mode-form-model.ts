import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import { taskAnswerCardActionsInput } from "./lark-task-answer-card-actions-model";
import type { ModelScenarioExecutionParameters } from "@getpaseo/protocol/model-scenarios";
import type {
  LarkChannelBotStatus,
  LarkChannelTarget,
  LarkPromptVariable,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteMessageRule,
  LarkSubstituteMode,
  LarkSubstituteModeCreateInput,
  LarkSubstituteTimeRange,
  LarkTaskListScope,
} from "@getpaseo/protocol/messages";
import {
  DEFAULT_LARK_BOT_DIALOGUE_ROUNDS,
  DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
  DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS,
  DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_EXCLUDE_RECENT_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_INTERVAL_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_LOOKBACK_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_GROUP_FOLLOWING_MESSAGE_COUNT,
  DEFAULT_LARK_SUBSTITUTE_GROUP_PREVIOUS_MESSAGE_COUNT,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_INTERVAL_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_LOOKBACK_MINUTES,
  DEFAULT_LARK_SUBSTITUTE_PRIVATE_PREVIOUS_MESSAGE_COUNT,
  getLarkSubstituteMessageContext,
  getLarkSubstituteGroupScan,
  LarkBotDialogueRoundsSchema,
} from "@getpaseo/protocol/messages";
import {
  createSubstituteRuleFormLists,
  validateSubstituteRuleFormLists,
} from "./lark-substitute-rule-form-model";
import { validateLarkPromptVariables } from "./lark-prompt-settings-form-model";
import { channelAutoArchiveInput } from "@/projects/config/project-auto-archive";
import { validateLarkRuleFormTrees, type LarkRuleFormTrees } from "./lark-rule-tree-form-model";
import {
  buildTaskIdentityInput,
  taskIdentityFormFields,
  type LarkTaskIdentityForm,
} from "./lark-task-identity-form";
import {
  buildTaskLockConfigFromForm,
  defaultTaskLockFormValue,
  taskLockFormValueFromConfig,
  type TaskLockFormValue,
} from "@/task-lock/task-lock-form";

export const TARGET_WORKSPACE = "workspace";
export const TARGET_ASSISTANT_PREFIX = "assistant:";
export const TARGET_TEAM_PREFIX = "team:";

export interface LarkSubstituteModeFormState
  extends LarkRuleFormTrees, LarkTaskIdentityForm, ModelScenarioExecutionParameters {
  modelScenarioId?: string | null;
  name: string;
  enabled: boolean;
  taskLock: TaskLockFormValue;
  taskListScope: LarkTaskListScope;
  botId: string | null;
  groupScanEnabled: boolean;
  groupScanIntervalMinutes: string;
  groupScanLookbackMinutes: string;
  groupScanExcludeRecentMinutes: string;
  privateScanEnabled: boolean;
  privateScanIntervalMinutes: string;
  privateScanLookbackMinutes: string;
  privateScanExcludeRecentMinutes: string;
  disclosureEnabled: boolean;
  replyMode: "thread" | "direct" | "quote";
  sendMode: "auto" | "review";
  answerEvaluationEnabled: boolean;
  answerCardActions?: LarkSubstituteModeCreateInput["answerCardActions"];
  replyMentionSender: boolean;
  voiceMessageEnabled: boolean;
  disclosurePrompt: string;
  customPrompt: string;
  includeCurrentMessage: boolean;
  includeInvocationContext: boolean;
  promptVariables: LarkPromptVariable[];
  maxBotDialogueRounds: string;
  delaySeconds: string;
  privatePreviousMessageCount: string;
  groupPreviousMessageCount: string;
  groupFollowingMessageCount: string;
  autoArchiveAgent: boolean;
  autoDeleteAgent: boolean;
  autoArchiveDays: string;
  weekdays: number[];
  startTime: string;
  endTime: string;
  timezone: string;
  audienceAllowRuleGroups: LarkSubstituteAudienceRuleGroup[];
  audienceDenyRuleGroups: LarkSubstituteAudienceRuleGroup[];
  messageAllowlist: LarkSubstituteMessageRule[];
  messageDenylist: LarkSubstituteMessageRule[];
  targetSelection: string;
  provider: string | null;
  model: string | null;
  modeId: string | null;
  thinkingOptionId: string | null;
  cwd: string;
}

export function getLarkBotLabel(bot: LarkChannelBotStatus): string {
  return bot.bot?.name || bot.name || bot.appId || bot.id;
}

export function getTargetSelection(target: LarkChannelTarget): string {
  if (target.kind === "assistant" && target.assistantId) {
    return `${TARGET_ASSISTANT_PREFIX}${target.assistantId}`;
  }
  if (target.kind === "team" && target.teamId) {
    return `${TARGET_TEAM_PREFIX}${target.teamId}`;
  }
  return TARGET_WORKSPACE;
}

function getInitialTarget(
  mode: LarkSubstituteMode | null | undefined,
  initialBot: LarkChannelBotStatus | null,
): LarkChannelTarget {
  return (
    mode?.target ??
    initialBot?.target ?? {
      kind: "workspace",
      provider: null,
      model: null,
      cwd: null,
      workspaceId: null,
    }
  );
}

export function createSubstituteModeFormState(
  mode: LarkSubstituteMode | null | undefined,
  bots: LarkChannelBotStatus[],
): LarkSubstituteModeFormState {
  if (mode) mode = migrateLarkTriggerRules(mode);
  const initialBot = bots.find((bot) => bot.id === mode?.botId) ?? bots[0] ?? null;
  const initialTarget = getInitialTarget(mode, initialBot);
  if (!mode) {
    return createDefaultFormState(initialBot, initialTarget);
  }
  return {
    ...createModeIdentityFields(mode, initialBot),
    ...taskIdentityFormFields(mode, true),
    ...createModeBehaviorFields(mode),
    autoArchiveDays: "1",
    ...createTimeFields(mode.activeTimeRanges[0]),
    ...createTargetFields(initialTarget),
  };
}

function createDefaultFormState(
  initialBot: LarkChannelBotStatus | null,
  initialTarget: LarkChannelTarget,
): LarkSubstituteModeFormState {
  return {
    name: "",
    enabled: true,
    taskLock: defaultTaskLockFormValue(),
    taskListScope: "processed",
    botId: initialBot?.id ?? null,
    groupScanEnabled: true,
    groupScanIntervalMinutes: String(DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_INTERVAL_MINUTES),
    groupScanLookbackMinutes: String(DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_LOOKBACK_MINUTES),
    groupScanExcludeRecentMinutes: String(
      DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_EXCLUDE_RECENT_MINUTES,
    ),
    privateScanEnabled: true,
    privateScanIntervalMinutes: String(DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_INTERVAL_MINUTES),
    privateScanLookbackMinutes: String(DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_LOOKBACK_MINUTES),
    privateScanExcludeRecentMinutes: String(
      DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
    ),
    disclosureEnabled: true,
    replyMode: "thread",
    sendMode: "auto",
    answerEvaluationEnabled: false,
    answerCardActions: null,
    replyMentionSender: true,
    voiceMessageEnabled: false,
    disclosurePrompt: "【机器人代答】",
    customPrompt: DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT,
    includeCurrentMessage: true,
    includeInvocationContext: true,
    promptVariables: [],
    maxBotDialogueRounds: String(DEFAULT_LARK_BOT_DIALOGUE_ROUNDS),
    delaySeconds: String(DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS),
    privatePreviousMessageCount: String(DEFAULT_LARK_SUBSTITUTE_PRIVATE_PREVIOUS_MESSAGE_COUNT),
    groupPreviousMessageCount: String(DEFAULT_LARK_SUBSTITUTE_GROUP_PREVIOUS_MESSAGE_COUNT),
    groupFollowingMessageCount: String(DEFAULT_LARK_SUBSTITUTE_GROUP_FOLLOWING_MESSAGE_COUNT),
    autoArchiveAgent: false,
    autoDeleteAgent: false,
    autoArchiveDays: "1",
    weekdays: [1, 2, 3, 4, 5, 6, 7],
    startTime: "",
    endTime: "",
    timezone: "Asia/Shanghai",
    ...createSubstituteRuleFormLists(null),
    targetSelection: getTargetSelection(initialTarget),
    provider: initialTarget.provider ?? null,
    modelScenarioId: initialTarget.modelScenarioId ?? null,
    model: initialTarget.model ?? null,
    modeId: initialTarget.modeId ?? null,
    thinkingOptionId: initialTarget.thinkingOptionId ?? null,
    speed: initialTarget.speed ?? null,
    models: initialTarget.models,
    planMode: initialTarget.planMode ?? null,
    cwd: initialTarget.cwd ?? "",
  };
}

function createModeIdentityFields(
  mode: LarkSubstituteMode,
  initialBot: LarkChannelBotStatus | null,
): Pick<LarkSubstituteModeFormState, "name" | "enabled" | "botId" | "taskListScope"> {
  return {
    name: mode.name,
    enabled: mode.enabled,
    taskListScope: mode.taskListScope ?? "processed",
    botId: initialBot?.id ?? null,
  };
}

function createModeBehaviorFields(
  mode: LarkSubstituteMode,
): Pick<
  LarkSubstituteModeFormState,
  | "taskLock"
  | "privateScanEnabled"
  | "groupScanEnabled"
  | "groupScanIntervalMinutes"
  | "groupScanLookbackMinutes"
  | "groupScanExcludeRecentMinutes"
  | "privateScanIntervalMinutes"
  | "privateScanLookbackMinutes"
  | "privateScanExcludeRecentMinutes"
  | "disclosureEnabled"
  | "replyMode"
  | "sendMode"
  | "answerEvaluationEnabled"
  | "answerCardActions"
  | "replyMentionSender"
  | "voiceMessageEnabled"
  | "disclosurePrompt"
  | "customPrompt"
  | "includeCurrentMessage"
  | "includeInvocationContext"
  | "promptVariables"
  | "maxBotDialogueRounds"
  | "delaySeconds"
  | "privatePreviousMessageCount"
  | "groupPreviousMessageCount"
  | "groupFollowingMessageCount"
  | "autoArchiveAgent"
  | "autoDeleteAgent"
  | "audienceAllowRuleGroups"
  | "audienceDenyRuleGroups"
  | "messageAllowlist"
  | "messageDenylist"
  | "audienceAllowTree"
  | "audienceDenyTree"
  | "messageAllowTree"
  | "messageDenyTree"
> {
  const groupScan = getLarkSubstituteGroupScan(mode);
  const messageContext = getLarkSubstituteMessageContext(mode);
  return {
    taskLock: taskLockFormValueFromConfig(mode.taskLock),
    groupScanEnabled: groupScan.enabled,
    groupScanIntervalMinutes: String(groupScan.intervalMinutes),
    groupScanLookbackMinutes: String(groupScan.lookbackMinutes),
    groupScanExcludeRecentMinutes: String(groupScan.excludeRecentMinutes),
    privateScanEnabled: mode.privateScan.enabled,
    privateScanIntervalMinutes: String(mode.privateScan.intervalMinutes),
    privateScanLookbackMinutes: String(mode.privateScan.lookbackMinutes),
    privateScanExcludeRecentMinutes: String(mode.privateScan.excludeRecentMinutes),
    disclosureEnabled: mode.disclosure.enabled,
    replyMode: mode.replyMode ?? "thread",
    sendMode: mode.sendMode ?? "auto",
    answerEvaluationEnabled: mode.answerEvaluationEnabled === true,
    answerCardActions: mode.answerCardActions ?? null,
    replyMentionSender: mode.replyMentionSender !== false,
    voiceMessageEnabled: mode.voiceMessageEnabled === true,
    disclosurePrompt: mode.disclosure.prompt,
    customPrompt: mode.customPrompt,
    includeCurrentMessage: mode.includeCurrentMessage ?? true,
    includeInvocationContext: mode.includeInvocationContext ?? true,
    promptVariables: (mode.promptVariables ?? []).slice(),
    maxBotDialogueRounds: String(mode.maxBotDialogueRounds ?? DEFAULT_LARK_BOT_DIALOGUE_ROUNDS),
    delaySeconds: String(mode.delaySeconds),
    privatePreviousMessageCount: String(messageContext.privatePreviousMessageCount),
    groupPreviousMessageCount: String(messageContext.groupPreviousMessageCount),
    groupFollowingMessageCount: String(messageContext.groupFollowingMessageCount),
    autoArchiveAgent: mode.autoArchiveAgent === true,
    autoDeleteAgent: mode.autoDeleteAgent === true,
    ...createSubstituteRuleFormLists(mode),
    audienceAllowTree: mode.audienceAllowTree,
    audienceDenyTree: mode.audienceDenyTree,
    messageAllowTree: mode.messageAllowTree,
    messageDenyTree: mode.messageDenyTree,
  };
}

function createTimeFields(
  firstRange: LarkSubstituteTimeRange | undefined,
): Pick<LarkSubstituteModeFormState, "weekdays" | "startTime" | "endTime" | "timezone"> {
  if (!firstRange) {
    return {
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      startTime: "",
      endTime: "",
      timezone: "Asia/Shanghai",
    };
  }
  return {
    weekdays: [...firstRange.weekdays],
    startTime: firstRange.startTime,
    endTime: firstRange.endTime,
    timezone: firstRange.timezone,
  };
}

function createTargetFields(
  target: LarkChannelTarget,
): Pick<
  LarkSubstituteModeFormState,
  | "targetSelection"
  | "provider"
  | "model"
  | "modeId"
  | "thinkingOptionId"
  | "cwd"
  | "modelScenarioId"
  | "speed"
  | "models"
  | "planMode"
> {
  return {
    targetSelection: getTargetSelection(target),
    provider: target.provider ?? null,
    modelScenarioId: target.modelScenarioId ?? null,
    model: target.model ?? null,
    modeId: target.modeId ?? null,
    thinkingOptionId: target.thinkingOptionId ?? null,
    speed: target.speed ?? null,
    models: target.models,
    planMode: target.planMode ?? null,
    cwd: target.cwd ?? "",
  };
}

function parseDelaySeconds(value: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 3_600) {
    throw new Error("延迟时间必须是 0 到 3600 的整数秒");
  }
  return parsed;
}

function parseScanMinutes(value: string, label: string, minimum: number): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < minimum) {
    throw new Error(`${label}必须是大于等于 ${minimum} 的整数分钟`);
  }
  return parsed;
}

function parseMessageCount(value: string, label: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) {
    throw new Error(`${label}必须是 0 到 100 的整数`);
  }
  return parsed;
}

function parseBotDialogueRounds(value: string): number {
  const result = LarkBotDialogueRoundsSchema.safeParse(Number(value));
  if (!result.success) {
    throw new Error("机器人、用户最大对话轮次必须是 1 到 100 的整数");
  }
  return result.data;
}

function validateWeekdays(value: readonly number[]): number[] {
  const weekdays = Array.from(new Set(value)).sort((left, right) => left - right);
  if (
    weekdays.length === 0 ||
    weekdays.some((weekday) => !Number.isInteger(weekday) || weekday < 1 || weekday > 7)
  ) {
    throw new Error("请至少选择一个星期，星期范围为 1 到 7");
  }
  return weekdays;
}

function buildActiveTimeRanges(
  form: LarkSubstituteModeFormState,
  mode: LarkSubstituteMode | null | undefined,
): LarkSubstituteTimeRange[] {
  if (!form.startTime.trim() && !form.endTime.trim()) {
    return [];
  }
  if (!form.startTime.trim() || !form.endTime.trim()) {
    throw new Error("开始时间和结束时间必须同时填写");
  }
  return [
    {
      id: mode?.activeTimeRanges[0]?.id ?? "default",
      weekdays: validateWeekdays(form.weekdays),
      startTime: form.startTime.trim(),
      endTime: form.endTime.trim(),
      timezone: form.timezone.trim() || "Asia/Shanghai",
    },
  ];
}

function buildTarget(form: LarkSubstituteModeFormState): LarkChannelTarget {
  const common = {
    provider: form.modelScenarioId ? null : form.provider,
    model: form.modelScenarioId ? null : form.model,
    modelScenarioId: form.modelScenarioId,
    modeId: form.modeId,
    thinkingOptionId: form.thinkingOptionId,
    speed: form.speed,
    models: form.modelScenarioId ? undefined : form.models,
    planMode: form.planMode,
    cwd: form.cwd.trim(),
    workspaceId: null,
  };
  if (form.targetSelection.startsWith(TARGET_ASSISTANT_PREFIX)) {
    return {
      kind: "assistant",
      assistantId: form.targetSelection.slice(TARGET_ASSISTANT_PREFIX.length),
      ...common,
    };
  }
  if (form.targetSelection.startsWith(TARGET_TEAM_PREFIX)) {
    return {
      kind: "team",
      teamId: form.targetSelection.slice(TARGET_TEAM_PREFIX.length),
      ...common,
    };
  }
  return { kind: "workspace", ...common };
}

function validateRequiredFields(
  form: LarkSubstituteModeFormState,
  selectedBot: LarkChannelBotStatus | null,
): void {
  if (!form.name.trim()) throw new Error("请输入替身模式名称");
  if (form.readIdentity?.type !== "user" && (!form.botId || !selectedBot))
    throw new Error("请选择飞书机器人");
  if (!form.modelScenarioId && !form.provider) throw new Error("请选择模型提供方");
  if (!form.modelScenarioId && !form.model) throw new Error("请选择模型");
}

export function buildSubstituteModeInput(input: {
  form: LarkSubstituteModeFormState;
  selectedBot: LarkChannelBotStatus | null;
  mode?: LarkSubstituteMode | null;
  archiveEdited?: boolean;
  supportsRuleTrees?: boolean;
  supportsReplyMode?: boolean;
  supportsUnifiedTasks?: boolean;
  supportsTaskAnswerEvaluations?: boolean;
  supportsTaskAnswerCardActions?: boolean;
  supportsVoiceMessageToggle?: boolean;
  supportsReplyMentionSender?: boolean;
  supportsTaskIdentities?: boolean;
}): LarkSubstituteModeCreateInput {
  const { selectedBot, mode } = input;
  const form = migrateLarkTriggerRules(input.form);
  validateRequiredFields(form, selectedBot);
  if (input.supportsVoiceMessageToggle === false && form.voiceMessageEnabled)
    throw new Error("请更新宿主后再启用自动语音消息");
  const identityFields = buildTaskIdentityInput(form, input.supportsTaskIdentities, true);
  if (input.supportsTaskAnswerEvaluations === false && form.answerEvaluationEnabled) {
    throw new Error("请更新宿主后再启用回答评价卡片");
  }
  if (input.supportsRuleTrees === false) throw new Error("请更新宿主后再保存规则树");
  const ruleLists = validateSubstituteRuleFormLists({
    audienceAllowRuleGroups:
      form.audienceAllowTree === undefined ? form.audienceAllowRuleGroups : [],
    audienceDenyRuleGroups: form.audienceDenyTree === undefined ? form.audienceDenyRuleGroups : [],
    messageAllowlist: form.messageAllowTree === undefined ? form.messageAllowlist : [],
    messageDenylist: form.messageDenyTree === undefined ? form.messageDenylist : [],
  });
  const ruleTrees = validateLarkRuleFormTrees(form);
  const privateScanLookbackMinutes = parseScanMinutes(
    form.privateScanLookbackMinutes,
    "私聊扫描范围",
    1,
  );
  const privateScanExcludeRecentMinutes = parseScanMinutes(
    form.privateScanExcludeRecentMinutes,
    "私聊排除最近时间",
    0,
  );
  if (privateScanExcludeRecentMinutes >= privateScanLookbackMinutes) {
    throw new Error("私聊排除最近时间必须小于扫描范围");
  }
  const groupScanLookbackMinutes = parseScanMinutes(
    form.groupScanLookbackMinutes,
    "群聊扫描范围",
    1,
  );
  const groupScanExcludeRecentMinutes = parseScanMinutes(
    form.groupScanExcludeRecentMinutes,
    "群聊排除最近时间",
    0,
  );
  if (groupScanExcludeRecentMinutes >= groupScanLookbackMinutes) {
    throw new Error("群聊排除最近时间必须小于扫描范围");
  }
  return {
    ...(input.supportsReplyMode !== false ? { replyMode: form.replyMode } : {}),
    ...taskAnswerCardActionsInput(form.answerCardActions, input.supportsTaskAnswerCardActions),
    ...(input.supportsReplyMentionSender !== false
      ? { replyMentionSender: form.replyMentionSender }
      : {}),
    ...(input.supportsUnifiedTasks !== false ? { sendMode: form.sendMode } : {}),
    ...identityFields,
    name: form.name.trim(),
    enabled: form.enabled,
    taskLock: buildTaskLockConfigFromForm(form.taskLock),
    ...(input.supportsTaskAnswerEvaluations !== false
      ? { answerEvaluationEnabled: form.answerEvaluationEnabled }
      : {}),
    ...(input.supportsVoiceMessageToggle !== false
      ? { voiceMessageEnabled: form.voiceMessageEnabled }
      : {}),
    taskListScope: form.taskListScope,
    botId: form.botId ?? "",
    groupScan: {
      enabled: form.groupScanEnabled,
      intervalMinutes: parseScanMinutes(form.groupScanIntervalMinutes, "群聊扫描间隔", 1),
      lookbackMinutes: groupScanLookbackMinutes,
      excludeRecentMinutes: groupScanExcludeRecentMinutes,
    },
    privateScan: {
      enabled: form.privateScanEnabled,
      intervalMinutes: parseScanMinutes(form.privateScanIntervalMinutes, "私聊扫描间隔", 1),
      lookbackMinutes: privateScanLookbackMinutes,
      excludeRecentMinutes: privateScanExcludeRecentMinutes,
    },
    disclosure: {
      enabled: form.disclosureEnabled,
      prompt: form.disclosurePrompt.trim() || "【机器人代答】",
    },
    customPrompt: form.customPrompt,
    includeCurrentMessage: form.includeCurrentMessage,
    includeInvocationContext: form.includeInvocationContext,
    promptVariables: validateLarkPromptVariables(form.promptVariables),
    maxBotDialogueRounds: parseBotDialogueRounds(form.maxBotDialogueRounds),
    delaySeconds: parseDelaySeconds(form.delaySeconds),
    messageContext: {
      privatePreviousMessageCount: parseMessageCount(
        form.privatePreviousMessageCount,
        "私聊上文消息数",
      ),
      groupPreviousMessageCount: parseMessageCount(
        form.groupPreviousMessageCount,
        "群聊上文消息数",
      ),
      groupFollowingMessageCount: parseMessageCount(
        form.groupFollowingMessageCount,
        "群聊下文消息数",
      ),
    },
    ...channelAutoArchiveInput(form, !mode || input.archiveEdited === true),
    groupCategoryAutoArchiveAgent: false,
    activeTimeRanges: buildActiveTimeRanges(form, mode),
    ...ruleLists,
    ...ruleTrees,
    audienceAllowlist: [],
    audienceDenylist: [],
    allowlist: [],
    denylist: [],
    target: buildTarget(form),
  };
}
