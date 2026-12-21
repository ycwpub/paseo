import { z } from "zod";
import { ModelScenarioExecutionParametersSchema } from "../../model-scenarios.js";
import { ModelReviewConfigSchema } from "../../model-review.js";
import { LarkAnswerCardActionsSchema } from "./answer-card-actions.js";
import { LarkReplyModeSchema } from "./reply-mode.js";
import { LarkDirectorySchema } from "./directory-types.js";
import { LarkQueuedMessageSchema } from "./queued-message-types.js";
import { LarkAgentDockSettingsSchema } from "./agent-dock-types.js";
import { LarkPromptSettingsShape } from "./prompt-variables.js";

export const LarkChannelDomainSchema = z.enum(["feishu", "lark"]);
export type LarkChannelDomain = z.infer<typeof LarkChannelDomainSchema>;

export const LarkChannelConnectionStatusSchema = z.enum([
  "disabled",
  "idle",
  "connecting",
  "connected",
  "error",
]);
export type LarkChannelConnectionStatus = z.infer<typeof LarkChannelConnectionStatusSchema>;

const LarkChannelWorkspaceTargetSchema = z.object({
  ...ModelScenarioExecutionParametersSchema.shape,
  kind: z.literal("workspace"),
  // COMPAT(modelScenarios): legacy targets use direct provider/model fields.
  modelScenarioId: z.string().min(1).nullable().optional(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  cwd: z.string().nullable(),
  workspaceId: z.string().nullable(),
  review: ModelReviewConfigSchema.nullable().optional(),
  // COMPAT(larkTargetProject): added in v0.7.0, remove optional after 2027-03-08.
  projectId: z.string().nullable().optional(),
});

const LarkChannelAssistantTargetSchema = z.object({
  ...ModelScenarioExecutionParametersSchema.shape,
  kind: z.literal("assistant"),
  modelScenarioId: z.string().min(1).nullable().optional(),
  assistantId: z.string().nullable(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  cwd: z.string().nullable(),
  workspaceId: z.string().nullable(),
  review: ModelReviewConfigSchema.nullable().optional(),
  // COMPAT(larkTargetProject): added in v0.7.0, remove optional after 2027-03-08.
  projectId: z.string().nullable().optional(),
});

const LarkChannelTeamTargetSchema = z.object({
  ...ModelScenarioExecutionParametersSchema.shape,
  kind: z.literal("team"),
  modelScenarioId: z.string().min(1).nullable().optional(),
  teamId: z.string().nullable(),
  provider: z.string().nullable().optional(),
  model: z.string().nullable().optional(),
  modeId: z.string().nullable().optional(),
  thinkingOptionId: z.string().nullable().optional(),
  cwd: z.string().nullable(),
  workspaceId: z.string().nullable(),
  review: ModelReviewConfigSchema.nullable().optional(),
  // COMPAT(larkTargetProject): added in v0.7.0, remove optional after 2027-03-08.
  projectId: z.string().nullable().optional(),
});

export const LarkChannelTargetSchema = z.discriminatedUnion("kind", [
  LarkChannelWorkspaceTargetSchema,
  LarkChannelAssistantTargetSchema,
  LarkChannelTeamTargetSchema,
]);
export type LarkChannelTarget = z.infer<typeof LarkChannelTargetSchema>;

export const LarkChannelBotSchema = z.object({
  name: z.string().optional(),
  avatarUrl: z.string().optional(),
});
export type LarkChannelBot = z.infer<typeof LarkChannelBotSchema>;

export const LarkChannelSubstituteSchema = z.object({
  enabled: z.boolean(),
  openId: z.string().nullable(),
  name: z.string().nullable(),
});
export type LarkChannelSubstitute = z.infer<typeof LarkChannelSubstituteSchema>;

export const LarkChannelPendingPairingSchema = z.object({
  code: z.string(),
  openId: z.string().nullable(),
  unionId: z.string().nullable(),
  chatId: z.string(),
  displayName: z.string(),
  createdAt: z.string(),
  expiresAt: z.string(),
});
export type LarkChannelPendingPairing = z.infer<typeof LarkChannelPendingPairingSchema>;

export const LarkChannelAuthorizedUserSchema = z.object({
  id: z.string(),
  openId: z.string().nullable(),
  unionId: z.string().nullable(),
  chatId: z.string(),
  displayName: z.string(),
  authorizedAt: z.string(),
});
export type LarkChannelAuthorizedUser = z.infer<typeof LarkChannelAuthorizedUserSchema>;

export const LarkChannelBotStatusSchema = z.object({
  ...LarkPromptSettingsShape,
  customPrompt: z.string().max(64000).optional(),
  id: z.string(),
  name: z.string().nullable(),
  enabled: z.boolean(),
  connectionStatus: LarkChannelConnectionStatusSchema,
  error: z.string().nullable(),
  appId: z.string().nullable(),
  hasAppSecret: z.boolean(),
  hasEncryptKey: z.boolean(),
  hasVerificationToken: z.boolean(),
  domain: LarkChannelDomainSchema,
  // COMPAT(larkReplyMode): optional for hosts and callers before v0.19.2; default thread.
  replyMode: LarkReplyModeSchema.optional(),
  // COMPAT(larkReplyMentionSender): omitted on wire means enabled at runtime.
  replyMentionSender: z.boolean().optional(),
  // COMPAT(larkBotAnswerEvaluations): added in v0.19.2, remove optional after 2027-06-11.
  answerEvaluationEnabled: z.boolean().optional(),
  // COMPAT(larkAnswerCardActions): added in v0.19.2; remove optional after 2027-06-16.
  answerCardActions: LarkAnswerCardActionsSchema.optional(),
  // COMPAT(larkVoiceMessageToggle): added in v0.19.2; omitted means off, retain optional on wire.
  voiceMessageEnabled: z.boolean().optional(),
  // COMPAT(larkProgressMessages): omitted means off; retain optional on the wire.
  progressMessagesEnabled: z.boolean().optional(),
  // COMPAT(larkBotRetention): added in v0.19.2, remove optional after 2027-06-11.
  autoArchiveAgent: z.boolean().optional(),
  autoDeleteAgent: z.boolean().optional(),
  autoArchiveDays: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  agentDock: LarkAgentDockSettingsSchema.optional(),
  target: LarkChannelTargetSchema,
  substitute: LarkChannelSubstituteSchema.default({
    enabled: false,
    openId: null,
    name: null,
  }),
  bot: LarkChannelBotSchema.nullable(),
  pendingPairings: z.array(LarkChannelPendingPairingSchema),
  authorizedUsers: z.array(LarkChannelAuthorizedUserSchema),
});
export type LarkChannelBotStatus = z.infer<typeof LarkChannelBotStatusSchema>;

export const LarkChannelStatusSchema = LarkChannelBotStatusSchema.omit({
  id: true,
  name: true,
}).extend({
  activeBotId: z.string().nullable().default(null),
  bots: z.array(LarkChannelBotStatusSchema).default([]),
  // COMPAT(larkDirectory): added in v0.3.2, remove optional parsing after 2027-02-19.
  directory: LarkDirectorySchema.optional(),
  // COMPAT(larkRelayQueue): added in v0.7.0, remove optional parsing after 2027-06-02.
  queuedMessages: z.array(LarkQueuedMessageSchema).optional(),
  agentDockDiagnostics: z
    .object({
      capabilities: z.record(z.string(), z.boolean()),
      records: z.array(z.record(z.string(), z.unknown())).max(200),
    })
    .optional(),
});
export type LarkChannelStatus = z.infer<typeof LarkChannelStatusSchema>;
