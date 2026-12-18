import { z } from "zod";
import { LarkAnswerCardActionsSchema } from "./answer-card-actions.js";
import { LarkReplyModeSchema } from "./reply-mode.js";

import { LarkChannelTargetSchema } from "./types.js";
import { TaskLockConfigSchema } from "../../task-lock.js";
import { LarkPromptSettingsShape } from "./prompt-variables.js";
import { LarkTaskListScopeSchema } from "./task-list-scope.js";
import { LarkTaskIdentityConfigShape, LarkTaskIdentityTaskShape } from "./task-identity.js";
import { LarkRuleTreeConfigShape, larkRuleTreeHasAI, type LarkRuleTree } from "./rule-tree.js";
import { LarkSubstituteAudienceRuleGroupSchema } from "./substitute-audience-rule-groups.js";
import {
  LarkBotDialogueRoundsSchema,
  LarkSubstituteMessageRuleSchema,
  LarkSubstituteQuestionRuleSchema,
  LarkSubstituteTimeRangeSchema,
} from "./substitute-types.js";

export const DEFAULT_LARK_GROUP_PROCESSOR_DELAY_SECONDS = 60;
export const DEFAULT_LARK_GROUP_PROCESSOR_SCAN_INTERVAL_MINUTES = 30;
export const DEFAULT_LARK_GROUP_PROCESSOR_SCAN_LOOKBACK_MINUTES = 60;
export const DEFAULT_LARK_GROUP_PROCESSOR_SCAN_EXCLUDE_RECENT_MINUTES = 10;
export const DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT = 10;
export const DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT =
  "结合群聊上下文，直接回答当前工作问题。仅回答工作相关问题；禁止泄露隐私信息；禁止代替用户做承诺。";

const ProcessorTimeRangeSchema = LarkSubstituteTimeRangeSchema.refine(
  (range) => {
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: range.timezone }).format(0);
      return true;
    } catch {
      return false;
    }
  },
  { message: "请输入有效时区，例如 Asia/Shanghai", path: ["timezone"] },
);

export const LARK_GROUP_MESSAGE_PROCESSOR_SENDER_KINDS = ["human", "bot", "app"] as const;
export type LarkGroupMessageProcessorSenderKind =
  (typeof LARK_GROUP_MESSAGE_PROCESSOR_SENDER_KINDS)[number];

export const LarkGroupMessageProcessorRealtimeSchema = z.object({
  enabled: z.boolean().default(true),
  delaySeconds: z
    .number()
    .int()
    .min(0)
    .max(3_600)
    .default(DEFAULT_LARK_GROUP_PROCESSOR_DELAY_SECONDS),
});
export type LarkGroupMessageProcessorRealtime = z.infer<
  typeof LarkGroupMessageProcessorRealtimeSchema
>;

export const LarkGroupMessageProcessorScanSchema = z
  .object({
    enabled: z.boolean().default(true),
    intervalMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(DEFAULT_LARK_GROUP_PROCESSOR_SCAN_INTERVAL_MINUTES),
    lookbackMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60)
      .default(DEFAULT_LARK_GROUP_PROCESSOR_SCAN_LOOKBACK_MINUTES),
    excludeRecentMinutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60)
      .default(DEFAULT_LARK_GROUP_PROCESSOR_SCAN_EXCLUDE_RECENT_MINUTES),
  })
  .refine((value) => value.excludeRecentMinutes < value.lookbackMinutes, {
    message: "群消息扫描的排除最近时间必须小于扫描范围",
    path: ["excludeRecentMinutes"],
  });
export type LarkGroupMessageProcessorScan = z.infer<typeof LarkGroupMessageProcessorScanSchema>;

export const LarkGroupMessageProcessorContextSchema = z.object({
  previousMessageCount: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT),
  followingMessageCount: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT),
});
export type LarkGroupMessageProcessorContext = z.infer<
  typeof LarkGroupMessageProcessorContextSchema
>;

export const LarkGroupMessageProcessorProcessingTypeSchema = z.enum(["ai", "bash"]);
export type LarkGroupMessageProcessorProcessingType = z.infer<
  typeof LarkGroupMessageProcessorProcessingTypeSchema
>;

function hasBashScript(value: {
  processingType?: LarkGroupMessageProcessorProcessingType;
  bashScript?: string;
}): boolean {
  return value.processingType !== "bash" || Boolean(value.bashScript?.trim());
}

const bashScriptRequired = { message: "请输入 Bash 脚本", path: ["bashScript"] };

export const LARK_GROUP_PROCESSOR_BASH_RULE_ERROR =
  "Bash 的 AI 黑白名单需要可用的 Agent 目标，请配置模型提供方及 Project";

export function larkGroupProcessorRequiresRuleAgent(value: {
  audienceAllowTree?: LarkRuleTree | null;
  audienceDenyTree?: LarkRuleTree | null;
  messageAllowTree?: LarkRuleTree | null;
  messageDenyTree?: LarkRuleTree | null;
  messageAllowlist?: readonly { type: string }[];
  messageDenylist?: readonly { type: string }[];
  questionAllowlist?: readonly unknown[];
  questionDenylist?: readonly unknown[];
  audienceAllowRuleGroups?: readonly { conversationRules: readonly { type: string }[] }[];
  audienceDenyRuleGroups?: readonly { conversationRules: readonly { type: string }[] }[];
}): boolean {
  return (
    [
      value.audienceAllowTree,
      value.audienceDenyTree,
      value.messageAllowTree,
      value.messageDenyTree,
    ].some(larkRuleTreeHasAI) ||
    [
      ...(value.messageAllowTree === undefined ? (value.messageAllowlist ?? []) : []),
      ...(value.messageDenyTree === undefined ? (value.messageDenylist ?? []) : []),
    ].some((rule) => rule.type === "ai") ||
    Boolean(
      (value.messageAllowTree === undefined &&
        value.messageAllowlist === undefined &&
        value.questionAllowlist?.length) ||
      (value.messageDenyTree === undefined &&
        value.messageDenylist === undefined &&
        value.questionDenylist?.length),
    ) ||
    [
      ...(value.audienceAllowTree === undefined ? (value.audienceAllowRuleGroups ?? []) : []),
      ...(value.audienceDenyTree === undefined ? (value.audienceDenyRuleGroups ?? []) : []),
    ].some((group) => group.conversationRules.some((rule) => rule.type === "group_ai_category"))
  );
}

export function hasLarkGroupProcessorBashCompatibleRules(
  value: Parameters<typeof larkGroupProcessorRequiresRuleAgent>[0] & {
    processingType?: string;
    target?: {
      provider?: string | null;
      cwd?: string | null;
      assistantId?: string | null;
      teamId?: string | null;
    };
  },
): boolean {
  if (value.processingType !== "bash" || !larkGroupProcessorRequiresRuleAgent(value)) return true;
  return Boolean(
    value.target?.cwd?.trim() &&
    (value.target.provider?.trim() || value.target.assistantId || value.target.teamId),
  );
}

const LarkGroupMessageProcessorObjectSchema = z.object({
  ...LarkRuleTreeConfigShape,
  ...LarkTaskIdentityConfigShape,
  id: z.string().min(1),
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  botId: z.string().trim(),
  // COMPAT(larkReplyMode): optional for hosts and callers before v0.19.2; default thread.
  replyMode: LarkReplyModeSchema.optional(),
  // COMPAT(larkReplyMentionSender): omitted on wire means enabled at runtime.
  replyMentionSender: z.boolean().optional(),
  // Omitted on legacy tasks; runtime enables evaluation cards only for explicit true.
  answerEvaluationEnabled: z.boolean().optional(),
  // COMPAT(larkTaskAnswerCardActions): added in v0.19.2; missing/null inherits the bot.
  answerCardActions: LarkAnswerCardActionsSchema.nullable().optional(),
  // COMPAT(larkVoiceMessageToggle): added in v0.19.2; omitted means off, retain optional on wire.
  voiceMessageEnabled: z.boolean().optional(),
  // COMPAT(larkTaskListScope): added in v0.19.2, remove fallback after 2027-12-09.
  taskListScope: LarkTaskListScopeSchema.optional(),
  realtime: LarkGroupMessageProcessorRealtimeSchema.default({
    enabled: true,
    delaySeconds: DEFAULT_LARK_GROUP_PROCESSOR_DELAY_SECONDS,
  }),
  scan: LarkGroupMessageProcessorScanSchema.default({
    enabled: true,
    intervalMinutes: DEFAULT_LARK_GROUP_PROCESSOR_SCAN_INTERVAL_MINUTES,
    lookbackMinutes: DEFAULT_LARK_GROUP_PROCESSOR_SCAN_LOOKBACK_MINUTES,
    excludeRecentMinutes: DEFAULT_LARK_GROUP_PROCESSOR_SCAN_EXCLUDE_RECENT_MINUTES,
  }),
  context: LarkGroupMessageProcessorContextSchema.default({
    previousMessageCount: DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT,
    followingMessageCount: DEFAULT_LARK_GROUP_PROCESSOR_CONTEXT_COUNT,
  }),
  // Absent on older processors: keep their static filter scope. Explicit [] denies all.
  audienceAllowRuleGroups: z.array(LarkSubstituteAudienceRuleGroupSchema).max(200).optional(),
  audienceDenyRuleGroups: z.array(LarkSubstituteAudienceRuleGroupSchema).max(200).optional(),
  messageAllowlist: z.array(LarkSubstituteMessageRuleSchema).max(200).optional(),
  messageDenylist: z.array(LarkSubstituteMessageRuleSchema).max(200).optional(),
  /** @deprecated Compatibility fields for processors saved before message rules gained match types. */
  questionAllowlist: z.array(LarkSubstituteQuestionRuleSchema).max(200).optional(),
  questionDenylist: z.array(LarkSubstituteQuestionRuleSchema).max(200).optional(),
  activeTimeRanges: z.array(ProcessorTimeRangeSchema).max(32).optional(),
  // Missing on older processors, which continue to use AI.
  processingType: LarkGroupMessageProcessorProcessingTypeSchema.optional(),
  bashScript: z.string().optional(),
  replyPrompt: z.string().max(20_000).default(DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT),
  ...LarkPromptSettingsShape,
  // Optional for older callers and persisted processors; runtime consumers fall back to ten rounds.
  maxBotDialogueRounds: LarkBotDialogueRoundsSchema.optional(),
  autoArchiveAgent: z.boolean().default(false),
  autoDeleteAgent: z.boolean().optional(),
  // Optional for callers predating Project archive settings; absence never writes Project policy.
  autoArchiveDays: z.number().int().min(0).optional(),
  target: LarkChannelTargetSchema,
  taskLock: TaskLockConfigSchema.nullable().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const LarkGroupMessageProcessorSchema = LarkGroupMessageProcessorObjectSchema.refine(
  hasBashScript,
  bashScriptRequired,
).refine((value) => !(value.autoArchiveAgent && value.autoDeleteAgent), {
  message: "自动归档与自动删除只能选择一个",
  path: ["autoDeleteAgent"],
});
export type LarkGroupMessageProcessor = z.infer<typeof LarkGroupMessageProcessorSchema>;

export const LarkGroupMessageProcessorCreateInputSchema =
  LarkGroupMessageProcessorObjectSchema.omit({
    id: true,
    createdAt: true,
    updatedAt: true,
  })
    .refine(hasBashScript, bashScriptRequired)
    .refine((value) => !(value.autoArchiveAgent && value.autoDeleteAgent), {
      message: "自动归档与自动删除只能选择一个",
      path: ["autoDeleteAgent"],
    });
export type LarkGroupMessageProcessorCreateInput = z.infer<
  typeof LarkGroupMessageProcessorCreateInputSchema
>;

export const LarkGroupMessageProcessorUpdateInputSchema =
  LarkGroupMessageProcessorCreateInputSchema;
export type LarkGroupMessageProcessorUpdateInput = z.infer<
  typeof LarkGroupMessageProcessorUpdateInputSchema
>;

export const LarkGroupMessageProcessorTaskSourceSchema = z.enum(["listener", "scan"]);
export type LarkGroupMessageProcessorTaskSource = z.infer<
  typeof LarkGroupMessageProcessorTaskSourceSchema
>;

export const LarkGroupMessageProcessorTaskStatusSchema = z.enum([
  "pending",
  "paused",
  "running",
  "completed",
  "skipped",
  "failed",
]);
export type LarkGroupMessageProcessorTaskStatus = z.infer<
  typeof LarkGroupMessageProcessorTaskStatusSchema
>;

export const LarkGroupMessageProcessorTaskFailureStageSchema = z.enum([
  "listener",
  "scan",
  "context",
  "processing",
  "reply",
]);
export type LarkGroupMessageProcessorTaskFailureStage = z.infer<
  typeof LarkGroupMessageProcessorTaskFailureStageSchema
>;

export const LarkGroupMessageProcessorBashResultSchema = z.object({
  stdout: z.string(),
  stderr: z.string(),
  exitCode: z.number().int().nullable(),
});
export type LarkGroupMessageProcessorBashResult = z.infer<
  typeof LarkGroupMessageProcessorBashResultSchema
>;

export const LarkGroupMessageProcessorTaskSchema = z.object({
  ...LarkTaskIdentityTaskShape,
  configurationSnapshot: LarkGroupMessageProcessorSchema.optional(),
  id: z.string().min(1),
  processorId: z.string().min(1),
  processorName: z.string().min(1),
  botId: z.string(),
  botAppId: z.string().min(1).optional(),
  source: LarkGroupMessageProcessorTaskSourceSchema,
  processingType: LarkGroupMessageProcessorProcessingTypeSchema.optional(),
  bashResult: LarkGroupMessageProcessorBashResultSchema.optional(),
  chatId: z.string().min(1),
  chatName: z.string().nullable(),
  messageId: z.string().min(1),
  senderOpenId: z.string().nullable(),
  senderName: z.string().nullable(),
  senderKind: z.enum(LARK_GROUP_MESSAGE_PROCESSOR_SENDER_KINDS).nullable().default(null),
  senderAppId: z.string().nullable().default(null),
  senderUnionId: z.string().nullable().default(null),
  content: z.string(),
  rawMessage: z.record(z.string(), z.unknown()).nullable().optional(),
  status: LarkGroupMessageProcessorTaskStatusSchema,
  scheduledAt: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  agentId: z.string().nullable(),
  error: z.string().nullable(),
  failureStage: LarkGroupMessageProcessorTaskFailureStageSchema.nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LarkGroupMessageProcessorTask = z.infer<typeof LarkGroupMessageProcessorTaskSchema>;

export const LarkGroupMessageProcessorTaskScanRangeSchema = z
  .object({
    lookbackMinutes: z.number().int().min(1).max(10_080),
    excludeRecentMinutes: z.number().int().min(0).max(10_079),
  })
  .refine((value) => value.excludeRecentMinutes < value.lookbackMinutes, {
    message: "excludeRecentMinutes must be less than lookbackMinutes",
    path: ["excludeRecentMinutes"],
  });
export type LarkGroupMessageProcessorTaskScanRange = z.infer<
  typeof LarkGroupMessageProcessorTaskScanRangeSchema
>;
