import { z } from "zod";

import { LarkChannelTargetSchema } from "./types.js";
import { LarkPromptSettingsShape } from "./prompt-variables.js";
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

export const LarkGroupMessageProcessorSourcePolicySchema = z.object({
  kinds: z
    .array(z.enum(LARK_GROUP_MESSAGE_PROCESSOR_SENDER_KINDS))
    .min(1)
    .max(LARK_GROUP_MESSAGE_PROCESSOR_SENDER_KINDS.length)
    .default(["human"]),
  senderIds: z.array(z.string().trim().min(1).max(200)).max(200).default([]),
});
export type LarkGroupMessageProcessorSourcePolicy = z.infer<
  typeof LarkGroupMessageProcessorSourcePolicySchema
>;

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

export const LarkGroupMessageProcessorSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  botId: z.string().trim().min(1),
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
  replyPrompt: z.string().max(20_000).default(DEFAULT_LARK_GROUP_PROCESSOR_REPLY_PROMPT),
  ...LarkPromptSettingsShape,
  // Optional for older callers and persisted processors; runtime consumers fall back to ten rounds.
  maxBotDialogueRounds: LarkBotDialogueRoundsSchema.optional(),
  source: LarkGroupMessageProcessorSourcePolicySchema.default({
    kinds: ["human"],
    senderIds: [],
  }),
  autoArchiveAgent: z.boolean().default(true),
  target: LarkChannelTargetSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LarkGroupMessageProcessor = z.infer<typeof LarkGroupMessageProcessorSchema>;

export const LarkGroupMessageProcessorCreateInputSchema = LarkGroupMessageProcessorSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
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

export const LarkGroupMessageProcessorTaskSchema = z.object({
  id: z.string().min(1),
  processorId: z.string().min(1),
  processorName: z.string().min(1),
  botId: z.string().min(1),
  botAppId: z.string().min(1).optional(),
  source: LarkGroupMessageProcessorTaskSourceSchema,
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
