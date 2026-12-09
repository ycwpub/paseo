import { z } from "zod";
import { LarkMessageRuleInputSchema } from "./message-rule-input.js";
import { LarkSubstituteAudienceRuleGroupSchema } from "./substitute-audience-rule-groups.js";
import { LarkChannelTargetSchema } from "./types.js";
import { LarkPromptSettingsShape } from "./prompt-variables.js";
import { LarkTaskListScopeSchema } from "./task-list-scope.js";

const LarkSubstituteUserRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("user"),
  openId: z.string().trim().nullable().default(null),
  name: z.string().trim().nullable().default(null),
  email: z.string().trim().nullable().default(null),
});

const LarkSubstituteGroupRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("group"),
  chatId: z.string().trim().min(1),
  groupId: z.string().trim().nullable().default(null),
  name: z.string().trim().nullable().default(null),
});

const LarkSubstituteGroupNameRegexRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("group_name_regex"),
  pattern: z.string().trim().min(1),
});

const LarkSubstituteGroupAiCategoryRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("group_ai_category"),
  description: z.string().trim().min(1),
});

const LarkSubstituteAllRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("all"),
});

const LarkSubstituteQuestionTypeRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("question_type"),
  description: z.string().trim().min(1),
});

export const LarkSubstituteRuleSchema = z.discriminatedUnion("type", [
  LarkSubstituteUserRuleSchema,
  LarkSubstituteGroupRuleSchema,
  LarkSubstituteGroupNameRegexRuleSchema,
  LarkSubstituteGroupAiCategoryRuleSchema,
  LarkSubstituteAllRuleSchema,
  LarkSubstituteQuestionTypeRuleSchema,
]);
export type LarkSubstituteRule = z.infer<typeof LarkSubstituteRuleSchema>;

export const LarkSubstituteAudienceRuleSchema = z.discriminatedUnion("type", [
  LarkSubstituteUserRuleSchema,
  LarkSubstituteGroupRuleSchema,
  LarkSubstituteGroupNameRegexRuleSchema,
  LarkSubstituteGroupAiCategoryRuleSchema,
  LarkSubstituteAllRuleSchema,
]);
export type LarkSubstituteAudienceRule = z.infer<typeof LarkSubstituteAudienceRuleSchema>;

const LarkSubstituteMessageAiRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("ai"),
  description: z.string().trim().min(1),
});

const LarkSubstituteMessageRegexRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("regex"),
  pattern: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

const LarkSubstituteMessagePythonRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("python"),
  script: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

const LarkSubstituteMessageEqualsRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("equals"),
  value: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

const LarkSubstituteMessageContainsRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("contains"),
  value: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

const LarkSubstituteMessageStartsWithRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("starts_with"),
  value: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

const LarkSubstituteMessageNotContainsRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("not_contains"),
  value: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

const LarkSubstituteMessageEndsWithRuleSchema = z.object({
  id: z.string().min(1),
  type: z.literal("ends_with"),
  value: z.string().trim().min(1),
  input: LarkMessageRuleInputSchema.optional(),
});

export const LarkSubstituteMessageRuleSchema = z.discriminatedUnion("type", [
  LarkSubstituteMessageAiRuleSchema,
  LarkSubstituteMessageRegexRuleSchema,
  LarkSubstituteMessagePythonRuleSchema,
  LarkSubstituteMessageEqualsRuleSchema,
  LarkSubstituteMessageContainsRuleSchema,
  LarkSubstituteMessageNotContainsRuleSchema,
  LarkSubstituteMessageStartsWithRuleSchema,
  LarkSubstituteMessageEndsWithRuleSchema,
]);
export type LarkSubstituteMessageRule = z.infer<typeof LarkSubstituteMessageRuleSchema>;

/** @deprecated Compatibility type for substitute modes saved before message rules gained types. */
export const LarkSubstituteQuestionRuleSchema = z.object({
  id: z.string().min(1),
  description: z.string().trim().min(1),
});
export type LarkSubstituteQuestionRule = z.infer<typeof LarkSubstituteQuestionRuleSchema>;

export const LarkSubstituteTimeRangeSchema = z.object({
  id: z.string().min(1),
  weekdays: z.array(z.number().int().min(1).max(7)).min(1),
  startTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
  endTime: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/u),
  timezone: z.string().trim().min(1).default("Asia/Shanghai"),
});
export type LarkSubstituteTimeRange = z.infer<typeof LarkSubstituteTimeRangeSchema>;

export const LarkSubstituteDisclosureSchema = z.object({
  enabled: z.boolean().default(true),
  prompt: z.string().max(1_000).default("【机器人代答】"),
});
export type LarkSubstituteDisclosure = z.infer<typeof LarkSubstituteDisclosureSchema>;

export const DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT =
  "仅回答工作相关问题；禁止泄露隐私信息；禁止代替用户做承诺。";
export const DEFAULT_LARK_BOT_DIALOGUE_ROUNDS = 10;
export const LarkBotDialogueRoundsSchema = z.number().int().min(1).max(100);
export const DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS = 10 * 60;
export const DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_INTERVAL_MINUTES = 30;
export const DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_LOOKBACK_MINUTES = 60;
export const DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES = 10;
export const DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_INTERVAL_MINUTES = 30;
export const DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_LOOKBACK_MINUTES = 60;
export const DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_EXCLUDE_RECENT_MINUTES = 10;
export const DEFAULT_LARK_SUBSTITUTE_PRIVATE_PREVIOUS_MESSAGE_COUNT = 10;
export const DEFAULT_LARK_SUBSTITUTE_GROUP_PREVIOUS_MESSAGE_COUNT = 10;
export const DEFAULT_LARK_SUBSTITUTE_GROUP_FOLLOWING_MESSAGE_COUNT = 10;

export const LarkSubstituteMessageContextSchema = z.object({
  privatePreviousMessageCount: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(DEFAULT_LARK_SUBSTITUTE_PRIVATE_PREVIOUS_MESSAGE_COUNT),
  groupPreviousMessageCount: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(DEFAULT_LARK_SUBSTITUTE_GROUP_PREVIOUS_MESSAGE_COUNT),
  groupFollowingMessageCount: z
    .number()
    .int()
    .min(0)
    .max(100)
    .default(DEFAULT_LARK_SUBSTITUTE_GROUP_FOLLOWING_MESSAGE_COUNT),
});
export type LarkSubstituteMessageContext = z.infer<typeof LarkSubstituteMessageContextSchema>;

export function getLarkSubstituteMessageContext(
  mode: Pick<LarkSubstituteMode, "messageContext">,
): LarkSubstituteMessageContext {
  return LarkSubstituteMessageContextSchema.parse(mode.messageContext ?? {});
}

export const LarkSubstitutePrivateScanSchema = z
  .object({
    enabled: z.boolean().default(true),
    intervalMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_INTERVAL_MINUTES),
    lookbackMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60)
      .default(DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_LOOKBACK_MINUTES),
    excludeRecentMinutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60)
      .default(DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES),
  })
  .refine((value) => value.excludeRecentMinutes < value.lookbackMinutes, {
    message: "私聊扫描的排除最近时间必须小于扫描范围",
    path: ["excludeRecentMinutes"],
  });
export type LarkSubstitutePrivateScan = z.infer<typeof LarkSubstitutePrivateScanSchema>;

export const LarkSubstituteGroupScanSchema = z
  .object({
    enabled: z.boolean().default(true),
    intervalMinutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .default(DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_INTERVAL_MINUTES),
    lookbackMinutes: z
      .number()
      .int()
      .min(1)
      .max(7 * 24 * 60)
      .default(DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_LOOKBACK_MINUTES),
    excludeRecentMinutes: z
      .number()
      .int()
      .min(0)
      .max(24 * 60)
      .default(DEFAULT_LARK_SUBSTITUTE_GROUP_SCAN_EXCLUDE_RECENT_MINUTES),
  })
  .refine((value) => value.excludeRecentMinutes < value.lookbackMinutes, {
    message: "群聊扫描的排除最近时间必须小于扫描范围",
    path: ["excludeRecentMinutes"],
  });
export type LarkSubstituteGroupScan = z.infer<typeof LarkSubstituteGroupScanSchema>;

export function getLarkSubstituteGroupScan(
  mode: Pick<LarkSubstituteMode, "groupScan">,
): LarkSubstituteGroupScan {
  return LarkSubstituteGroupScanSchema.parse(mode.groupScan ?? {});
}

const LarkSubstituteModeObjectSchema = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1).max(100),
  enabled: z.boolean(),
  botId: z.string().trim().min(1),
  // COMPAT(larkTaskListScope): added in v0.19.2, remove fallback after 2027-12-09.
  taskListScope: LarkTaskListScopeSchema.optional(),
  privateScan: LarkSubstitutePrivateScanSchema.default({
    enabled: true,
    intervalMinutes: DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_INTERVAL_MINUTES,
    lookbackMinutes: DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_LOOKBACK_MINUTES,
    excludeRecentMinutes: DEFAULT_LARK_SUBSTITUTE_PRIVATE_SCAN_EXCLUDE_RECENT_MINUTES,
  }),
  /**
   * Optional for persisted modes created before configurable group scanning.
   * Runtime consumers must use getLarkSubstituteGroupScan() so those modes keep
   * the historical enabled 30/60/10 behavior.
   */
  groupScan: LarkSubstituteGroupScanSchema.optional(),
  disclosure: LarkSubstituteDisclosureSchema,
  customPrompt: z.string().max(10_000).default(DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT),
  ...LarkPromptSettingsShape,
  // Optional for older callers and persisted modes; runtime consumers fall back to ten rounds.
  maxBotDialogueRounds: LarkBotDialogueRoundsSchema.optional(),
  delaySeconds: z.number().int().min(0).max(3_600).default(DEFAULT_LARK_SUBSTITUTE_DELAY_SECONDS),
  /**
   * Optional for persisted modes created before configurable context windows.
   * Runtime consumers must use getLarkSubstituteMessageContext().
   */
  messageContext: LarkSubstituteMessageContextSchema.optional(),
  autoArchiveAgent: z.boolean().default(false),
  autoDeleteAgent: z.boolean().optional(),
  // Optional for callers predating Project archive settings; absence never writes Project policy.
  autoArchiveDays: z.number().int().min(0).optional(),
  /**
   * Independent auto-archive toggle for the group-category classification agent
   * spawned during pre-admission. Defaults to false so classification sessions
   * are kept for review unless explicitly configured.
   */
  groupCategoryAutoArchiveAgent: z.boolean().default(false),
  activeTimeRanges: z.array(LarkSubstituteTimeRangeSchema).max(32).default([]),
  audienceAllowlist: z.array(LarkSubstituteAudienceRuleSchema).max(200).optional(),
  audienceDenylist: z.array(LarkSubstituteAudienceRuleSchema).max(200).optional(),
  // COMPAT(larkSubstituteAudienceRuleGroups): added in v0.7.0, optional for older app/daemon pairs.
  audienceAllowRuleGroups: z.array(LarkSubstituteAudienceRuleGroupSchema).max(200).optional(),
  // COMPAT(larkSubstituteAudienceRuleGroups): added in v0.7.0, optional for older app/daemon pairs.
  audienceDenyRuleGroups: z.array(LarkSubstituteAudienceRuleGroupSchema).max(200).optional(),
  messageAllowlist: z.array(LarkSubstituteMessageRuleSchema).max(200).optional(),
  messageDenylist: z.array(LarkSubstituteMessageRuleSchema).max(200).optional(),
  /** @deprecated Compatibility fields for modes saved before message rules gained match types. */
  questionAllowlist: z.array(LarkSubstituteQuestionRuleSchema).max(200).optional(),
  questionDenylist: z.array(LarkSubstituteQuestionRuleSchema).max(200).optional(),
  /** @deprecated Compatibility fields for substitute modes created before split rule lists. */
  allowlist: z.array(LarkSubstituteRuleSchema).max(200).default([]),
  /** @deprecated Compatibility fields for substitute modes created before split rule lists. */
  denylist: z.array(LarkSubstituteRuleSchema).max(200).default([]),
  target: LarkChannelTargetSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export const LarkSubstituteModeSchema = LarkSubstituteModeObjectSchema.refine(
  (value) => !(value.autoArchiveAgent && value.autoDeleteAgent),
  { message: "自动归档与自动删除只能选择一个", path: ["autoDeleteAgent"] },
);
export type LarkSubstituteMode = z.infer<typeof LarkSubstituteModeSchema>;

export const LarkSubstituteModeCreateInputSchema = LarkSubstituteModeObjectSchema.omit({
  id: true,
  createdAt: true,
  updatedAt: true,
})
  .extend({
    // Keep the request field optional for older app/daemon pairs. The persisted
    // mode schema applies the default so runtime consumers always receive false.
    autoArchiveAgent: z.boolean().optional(),
  })
  .refine((value) => !(value.autoArchiveAgent && value.autoDeleteAgent), {
    message: "自动归档与自动删除只能选择一个",
    path: ["autoDeleteAgent"],
  });
export type LarkSubstituteModeCreateInput = z.infer<typeof LarkSubstituteModeCreateInputSchema>;

export const LarkSubstituteModeUpdateInputSchema = LarkSubstituteModeCreateInputSchema;
export type LarkSubstituteModeUpdateInput = z.infer<typeof LarkSubstituteModeUpdateInputSchema>;
