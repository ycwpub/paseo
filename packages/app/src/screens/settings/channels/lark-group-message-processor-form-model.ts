import { migrateLarkTriggerRules } from "@getpaseo/protocol/channel/lark/trigger-rules";
import { taskAnswerCardActionsInput } from "./lark-task-answer-card-actions-model";
import type { ModelScenarioExecutionParameters } from "@getpaseo/protocol/model-scenarios";
import type {
  LarkChannelBotStatus,
  LarkChannelTarget,
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorCreateInput,
  LarkGroupMessageProcessorProcessingType,
  LarkPromptVariable,
  LarkSubstituteTimeRange,
  LarkTaskListScope,
} from "@getpaseo/protocol/messages";
import {
  DEFAULT_LARK_BOT_DIALOGUE_ROUNDS,
  DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT,
} from "@getpaseo/protocol/messages";
import type { LarkProjectBindingMode } from "./lark-project-binding-fields";
import { validateLarkPromptVariables } from "./lark-prompt-settings-form-model";
import { channelAutoArchiveInput } from "@/projects/config/project-auto-archive";
import {
  buildTaskIdentityInput,
  taskIdentityFormFields,
  type LarkTaskIdentityForm,
} from "./lark-task-identity-form";
import {
  questionRulesToMessageRules,
  validateSubstituteRuleFormLists,
} from "./lark-substitute-rule-form-model";
import {
  larkRuleFormRequiresAgent,
  validateLarkRuleFormTrees,
  type LarkRuleFormTrees,
} from "./lark-rule-tree-form-model";
import {
  buildTaskLockConfigFromForm,
  defaultTaskLockFormValue,
  taskLockFormValueFromConfig,
  type TaskLockFormValue,
} from "@/task-lock/task-lock-form";

export const TARGET_WORKSPACE = "workspace";
export const TARGET_ASSISTANT_PREFIX = "assistant:";
export const TARGET_TEAM_PREFIX = "team:";

export type ProcessorRuleFields = LarkRuleFormTrees &
  Pick<
    LarkGroupMessageProcessorCreateInput,
    | "audienceAllowRuleGroups"
    | "audienceDenyRuleGroups"
    | "messageAllowlist"
    | "messageDenylist"
    | "activeTimeRanges"
  >;

export interface ProcessorForm
  extends ProcessorRuleFields, LarkTaskIdentityForm, ModelScenarioExecutionParameters {
  modelScenarioId?: string | null;
  name: string;
  enabled: boolean;
  taskLock: TaskLockFormValue;
  replyMode: "thread" | "direct" | "quote";
  answerEvaluationEnabled: boolean;
  answerCardActions?: LarkGroupMessageProcessorCreateInput["answerCardActions"];
  replyMentionSender: boolean;
  voiceMessageEnabled: boolean;
  taskListScope: LarkTaskListScope;
  botId: string;
  realtimeEnabled: boolean;
  delaySeconds: string;
  scanEnabled: boolean;
  scanIntervalMinutes: string;
  scanLookbackMinutes: string;
  scanExcludeRecentMinutes: string;
  previousMessageCount: string;
  followingMessageCount: string;
  processingType: LarkGroupMessageProcessorProcessingType;
  bashScript: string;
  replyPrompt: string;
  includeCurrentMessage: boolean;
  includeInvocationContext: boolean;
  promptVariables: LarkPromptVariable[];
  maxBotDialogueRounds: string;
  autoArchiveAgent: boolean;
  autoDeleteAgent: boolean;
  autoArchiveDays: string;
  cwd: string;
  provider: string;
  model: string;
  modeId: string | null;
  thinkingOptionId: string | null;
  targetSelection: string;
}

export type TextFormField =
  | "name"
  | "delaySeconds"
  | "scanIntervalMinutes"
  | "scanLookbackMinutes"
  | "scanExcludeRecentMinutes"
  | "previousMessageCount"
  | "followingMessageCount"
  | "bashScript"
  | "replyPrompt"
  | "maxBotDialogueRounds"
  | "cwd"
  | "provider"
  | "model"
  | "targetSelection";

export type BooleanFormField =
  | "enabled"
  | "answerEvaluationEnabled"
  | "replyMentionSender"
  | "voiceMessageEnabled"
  | "realtimeEnabled"
  | "scanEnabled"
  | "autoArchiveAgent"
  | "autoDeleteAgent";

function toInteger(value: string, label: string, min: number, max: number): number {
  const number = Number(value.trim());
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label}必须是 ${min} 到 ${max} 的整数`);
  }
  return number;
}

function targetSelectionFor(target: LarkChannelTarget | null): string {
  if (target?.kind === "assistant" && target.assistantId) {
    return `${TARGET_ASSISTANT_PREFIX}${target.assistantId}`;
  }
  if (target?.kind === "team" && target.teamId) {
    return `${TARGET_TEAM_PREFIX}${target.teamId}`;
  }
  return TARGET_WORKSPACE;
}

function targetFormValues(target: LarkChannelTarget | null) {
  return {
    cwd: target?.cwd ?? "",
    provider: target?.provider ?? "",
    modelScenarioId: target?.modelScenarioId ?? null,
    model: target?.model ?? "",
    modeId: target?.modeId ?? null,
    thinkingOptionId: target?.thinkingOptionId ?? null,
    speed: target?.speed ?? null,
    models: target?.models,
    planMode: target?.planMode ?? null,
    targetSelection: targetSelectionFor(target),
  };
}

function defaultProcessorForm(target: LarkChannelTarget | null, botId: string): ProcessorForm {
  return {
    name: "",
    enabled: true,
    taskLock: defaultTaskLockFormValue(),
    replyMode: "thread",
    answerEvaluationEnabled: false,
    answerCardActions: null,
    replyMentionSender: true,
    voiceMessageEnabled: false,
    taskListScope: "processed",
    botId,
    realtimeEnabled: true,
    delaySeconds: "60",
    scanEnabled: true,
    scanIntervalMinutes: "30",
    scanLookbackMinutes: "60",
    scanExcludeRecentMinutes: "10",
    previousMessageCount: "10",
    followingMessageCount: "10",
    processingType: "ai",
    bashScript: "",
    replyPrompt: DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT,
    includeCurrentMessage: true,
    includeInvocationContext: true,
    promptVariables: [],
    maxBotDialogueRounds: String(DEFAULT_LARK_BOT_DIALOGUE_ROUNDS),
    autoArchiveAgent: false,
    autoDeleteAgent: false,
    autoArchiveDays: "1",
    ...targetFormValues(target),
    audienceAllowRuleGroups: [],
    audienceDenyRuleGroups: [],
    messageAllowlist: [],
    messageDenylist: [],
    activeTimeRanges: [],
  };
}

function storedProcessorForm(
  processor: LarkGroupMessageProcessor,
  target: LarkChannelTarget | null,
): ProcessorForm {
  return {
    ...taskIdentityFormFields(processor),
    name: processor.name,
    enabled: processor.enabled,
    taskLock: taskLockFormValueFromConfig(processor.taskLock),
    replyMode: processor.replyMode ?? "thread",
    answerEvaluationEnabled: processor.answerEvaluationEnabled === true,
    answerCardActions: processor.answerCardActions ?? null,
    replyMentionSender: processor.replyMentionSender !== false,
    voiceMessageEnabled: processor.voiceMessageEnabled === true,
    taskListScope: processor.taskListScope ?? "processed",
    botId: processor.botId,
    realtimeEnabled: processor.realtime.enabled,
    delaySeconds: String(processor.realtime.delaySeconds),
    scanEnabled: processor.scan.enabled,
    scanIntervalMinutes: String(processor.scan.intervalMinutes),
    scanLookbackMinutes: String(processor.scan.lookbackMinutes),
    scanExcludeRecentMinutes: String(processor.scan.excludeRecentMinutes),
    previousMessageCount: String(processor.context.previousMessageCount),
    followingMessageCount: String(processor.context.followingMessageCount),
    processingType: processor.processingType ?? "ai",
    bashScript: processor.bashScript ?? "",
    replyPrompt: processor.replyPrompt,
    includeCurrentMessage: processor.includeCurrentMessage ?? true,
    includeInvocationContext: processor.includeInvocationContext ?? true,
    promptVariables: (processor.promptVariables ?? []).slice(),
    maxBotDialogueRounds: String(
      processor.maxBotDialogueRounds ?? DEFAULT_LARK_BOT_DIALOGUE_ROUNDS,
    ),
    autoArchiveAgent: processor.autoArchiveAgent,
    autoDeleteAgent: processor.autoDeleteAgent === true,
    autoArchiveDays: "1",
    ...targetFormValues(target),
    ...storedProcessorRuleFields(processor),
  };
}

export function formFromProcessor(
  processor: LarkGroupMessageProcessor | null | undefined,
  bots: readonly LarkChannelBotStatus[],
): ProcessorForm {
  if (processor) processor = migrateLarkTriggerRules(processor);
  const target = processor?.target ?? bots[0]?.target ?? null;
  if (!processor) {
    return defaultProcessorForm(target, bots[0]?.id ?? "");
  }
  return storedProcessorForm(processor, target);
}

function buildTarget(input: {
  speed?: string | null;
  models?: import("@getpaseo/protocol/model-scenarios").ModelScenarioExecutionParameters["models"];
  planMode?: boolean | null;
  modelScenarioId?: string | null;
  targetSelection: string;
  provider: string;
  model: string;
  modeId: string | null;
  thinkingOptionId: string | null;
  cwd: string;
  projectId: string | null;
}): LarkChannelTarget {
  const shared = {
    provider: input.modelScenarioId ? null : input.provider || null,
    model: input.modelScenarioId ? null : input.model || null,
    modelScenarioId: input.modelScenarioId,
    modeId: input.modeId,
    thinkingOptionId: input.thinkingOptionId,
    speed: input.speed,
    models: input.modelScenarioId ? undefined : input.models,
    planMode: input.planMode,
    cwd: input.cwd,
    workspaceId: null,
    projectId: input.projectId,
  };
  if (input.targetSelection.startsWith(TARGET_ASSISTANT_PREFIX)) {
    return {
      kind: "assistant",
      assistantId: input.targetSelection.slice(TARGET_ASSISTANT_PREFIX.length) || null,
      ...shared,
    };
  }
  if (input.targetSelection.startsWith(TARGET_TEAM_PREFIX)) {
    return {
      kind: "team",
      teamId: input.targetSelection.slice(TARGET_TEAM_PREFIX.length) || null,
      ...shared,
    };
  }
  return { kind: "workspace", ...shared };
}

export function validateProcessorForm(
  form: ProcessorForm,
  projectMode: LarkProjectBindingMode,
  supportsBash = true,
  supportsBashAgent = true,
): {
  scan: LarkGroupMessageProcessorCreateInput["scan"];
  context: LarkGroupMessageProcessorCreateInput["context"];
} {
  if (!form.name.trim()) throw new Error("请输入处理器名称");
  if (!form.botId && form.readIdentity?.type !== "user") throw new Error("请选择飞书机器人");
  if (form.processingType === "bash" && !supportsBash) {
    throw new Error("更新宿主后可使用 Bash 处理");
  }
  validateProcessingFields(form);
  buildTaskLockConfigFromForm(form.taskLock);
  channelAutoArchiveInput(form, true);
  if (form.processingType === "bash" && larkRuleFormRequiresAgent(form) && !supportsBashAgent) {
    throw new Error("更新宿主后可使用 Bash 的 AI 黑白名单");
  }
  if (
    (form.processingType !== "bash" || larkRuleFormRequiresAgent(form)) &&
    !form.modelScenarioId &&
    !form.provider.trim()
  ) {
    throw new Error("请选择模型提供方");
  }
  if (projectMode === "existing" && !form.cwd.trim()) {
    throw new Error("请选择已有 Project");
  }
  validateProcessorRuleFields(form);
  validateLarkPromptVariables(form.promptVariables);
  toInteger(form.maxBotDialogueRounds, "机器人、用户最大对话轮次", 1, 100);
  const scan = {
    enabled: form.scanEnabled,
    intervalMinutes: toInteger(form.scanIntervalMinutes, "扫描间隔", 1, 1440),
    lookbackMinutes: toInteger(form.scanLookbackMinutes, "扫描范围", 1, 10080),
    excludeRecentMinutes: toInteger(form.scanExcludeRecentMinutes, "排除最近", 0, 10079),
  };
  if (scan.excludeRecentMinutes >= scan.lookbackMinutes) {
    throw new Error("排除最近时间必须小于扫描范围");
  }
  return {
    scan,
    context: {
      previousMessageCount: toInteger(form.previousMessageCount, "前文消息数量", 0, 100),
      followingMessageCount: toInteger(form.followingMessageCount, "后文消息数量", 0, 100),
    },
  };
}

export function assertProcessorAnswerEvaluationSupported(
  form: Pick<ProcessorForm, "answerEvaluationEnabled">,
  supported: boolean | undefined,
): void {
  if (supported === false && form.answerEvaluationEnabled) {
    throw new Error("请更新宿主后再启用回答评价卡片");
  }
}

export function buildProcessorInput(input: {
  form: ProcessorForm;
  scan: LarkGroupMessageProcessorCreateInput["scan"];
  context: LarkGroupMessageProcessorCreateInput["context"];
  cwd: string;
  projectId: string | null;
  supportsTaskListScope?: boolean;
  isEditing?: boolean;
  archiveEdited?: boolean;
  supportsRuleTrees?: boolean;
  supportsReplyMode?: boolean;
  supportsTaskAnswerEvaluations?: boolean;
  supportsTaskAnswerCardActions?: boolean;
  supportsVoiceMessageToggle?: boolean;
  supportsReplyMentionSender?: boolean;
  supportsTaskIdentities?: boolean;
}): LarkGroupMessageProcessorCreateInput {
  input = { ...input, form: migrateLarkTriggerRules(input.form) };
  if (input.supportsRuleTrees === false) throw new Error("请更新宿主后再保存规则树");
  assertProcessorAnswerEvaluationSupported(input.form, input.supportsTaskAnswerEvaluations);
  if (input.supportsVoiceMessageToggle === false && input.form.voiceMessageEnabled)
    throw new Error("请更新宿主后再启用自动语音消息");
  validateProcessingFields(input.form);
  const taskLock = buildTaskLockConfigFromForm(input.form.taskLock);
  if (
    larkRuleFormRequiresAgent(input.form) &&
    !input.form.modelScenarioId &&
    !input.form.provider.trim()
  ) {
    throw new Error("请选择模型提供方");
  }
  return {
    ...(input.supportsReplyMode !== false ? { replyMode: input.form.replyMode } : {}),
    ...taskAnswerCardActionsInput(
      input.form.answerCardActions,
      input.supportsTaskAnswerCardActions,
    ),
    ...(input.supportsReplyMentionSender !== false
      ? { replyMentionSender: input.form.replyMentionSender }
      : {}),
    ...buildTaskIdentityInput(input.form, input.supportsTaskIdentities),
    name: input.form.name.trim(),
    enabled: input.form.enabled,
    taskLock,
    ...(input.supportsTaskAnswerEvaluations !== false
      ? { answerEvaluationEnabled: input.form.answerEvaluationEnabled }
      : {}),
    ...(input.supportsVoiceMessageToggle !== false
      ? { voiceMessageEnabled: input.form.voiceMessageEnabled }
      : {}),
    ...(input.supportsTaskListScope !== false ? { taskListScope: input.form.taskListScope } : {}),
    botId: input.form.botId,
    realtime: {
      enabled: input.form.realtimeEnabled,
      delaySeconds: toInteger(input.form.delaySeconds, "实时等待时间", 0, 3600),
    },
    scan: input.scan,
    context: input.context,
    processingType: input.form.processingType,
    bashScript: input.form.bashScript,
    replyPrompt: input.form.replyPrompt,
    includeCurrentMessage: input.form.includeCurrentMessage,
    includeInvocationContext: input.form.includeInvocationContext,
    promptVariables: validateLarkPromptVariables(input.form.promptVariables),
    maxBotDialogueRounds: toInteger(
      input.form.maxBotDialogueRounds,
      "机器人、用户最大对话轮次",
      1,
      100,
    ),
    ...channelAutoArchiveInput(input.form, !input.isEditing || input.archiveEdited === true),
    ...validateProcessorRuleFields(input.form),
    target: buildTarget({
      targetSelection: input.form.targetSelection,
      provider: input.form.provider.trim(),
      modelScenarioId: input.form.modelScenarioId,
      model: input.form.model.trim(),
      modeId: input.form.modeId,
      thinkingOptionId: input.form.thinkingOptionId,
      speed: input.form.speed,
      models: input.form.models,
      planMode: input.form.planMode,
      cwd: input.cwd,
      projectId: input.projectId,
    }),
  };
}

function validateProcessingFields(form: ProcessorForm): void {
  if (form.processingType === "bash" && !form.bashScript.trim()) {
    throw new Error("请输入 Bash 脚本");
  }
}

function processorRuleFields(
  form: ProcessorRuleFields,
  values: ProcessorRuleFields = form,
): ProcessorRuleFields {
  return {
    ...(form.audienceAllowRuleGroups === undefined
      ? {}
      : { audienceAllowRuleGroups: values.audienceAllowRuleGroups }),
    ...(form.audienceDenyRuleGroups === undefined
      ? {}
      : { audienceDenyRuleGroups: values.audienceDenyRuleGroups }),
    ...(form.messageAllowlist === undefined ? {} : { messageAllowlist: values.messageAllowlist }),
    ...(form.messageDenylist === undefined ? {} : { messageDenylist: values.messageDenylist }),
    ...(form.activeTimeRanges === undefined ? {} : { activeTimeRanges: values.activeTimeRanges }),
  };
}

function storedProcessorRuleFields(processor: LarkGroupMessageProcessor): ProcessorRuleFields {
  const messageAllowlist =
    processor.messageAllowlist ?? questionRulesToMessageRules(processor.questionAllowlist);
  const messageDenylist =
    processor.messageDenylist ?? questionRulesToMessageRules(processor.questionDenylist);
  return {
    audienceAllowTree: processor.audienceAllowTree,
    audienceDenyTree: processor.audienceDenyTree,
    messageAllowTree: processor.messageAllowTree,
    messageDenyTree: processor.messageDenyTree,
    ...(processor.audienceAllowRuleGroups === undefined
      ? {}
      : { audienceAllowRuleGroups: processor.audienceAllowRuleGroups }),
    ...(processor.audienceDenyRuleGroups === undefined
      ? {}
      : { audienceDenyRuleGroups: processor.audienceDenyRuleGroups }),
    ...(messageAllowlist === undefined ? {} : { messageAllowlist }),
    ...(messageDenylist === undefined ? {} : { messageDenylist }),
    ...(processor.activeTimeRanges === undefined
      ? {}
      : { activeTimeRanges: processor.activeTimeRanges }),
  };
}

function validateProcessorRuleFields(form: ProcessorRuleFields): ProcessorRuleFields {
  const lists = validateSubstituteRuleFormLists({
    audienceAllowRuleGroups:
      form.audienceAllowTree === undefined ? (form.audienceAllowRuleGroups ?? []) : [],
    audienceDenyRuleGroups:
      form.audienceDenyTree === undefined ? (form.audienceDenyRuleGroups ?? []) : [],
    messageAllowlist: form.messageAllowTree === undefined ? (form.messageAllowlist ?? []) : [],
    messageDenylist: form.messageDenyTree === undefined ? (form.messageDenylist ?? []) : [],
  });
  return {
    ...processorRuleFields(form, {
      ...lists,
      activeTimeRanges: form.activeTimeRanges?.map(validateTimeRange),
    }),
    ...validateLarkRuleFormTrees(form),
  };
}

function validateTimeRange(range: LarkSubstituteTimeRange): LarkSubstituteTimeRange {
  const weekdays = [...new Set(range.weekdays)].sort((left, right) => left - right);
  if (
    weekdays.length === 0 ||
    weekdays.some((weekday) => !Number.isInteger(weekday) || weekday < 1 || weekday > 7)
  ) {
    throw new Error("请至少选择一个星期，星期范围为 1 到 7");
  }
  const startTime = range.startTime.trim();
  const endTime = range.endTime.trim();
  if (!startTime || !endTime) throw new Error("开始时间和结束时间必须同时填写");
  const timePattern = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;
  if (!timePattern.test(startTime) || !timePattern.test(endTime)) {
    throw new Error("开始时间和结束时间必须使用 HH:mm 格式");
  }
  const timezone = range.timezone.trim() || "Asia/Shanghai";
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone }).format(0);
  } catch {
    throw new Error("请输入有效时区，例如 Asia/Shanghai 或 UTC");
  }
  return {
    ...range,
    weekdays,
    startTime,
    endTime,
    timezone,
  };
}
