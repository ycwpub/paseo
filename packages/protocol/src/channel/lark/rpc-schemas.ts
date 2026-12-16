import { z } from "zod";
import { LarkReplyModeSchema } from "./reply-mode.js";
import { LarkAgentDockSettingsSchema } from "./agent-dock-types.js";
import { LarkAnswerCardActionsSchema } from "./answer-card-actions.js";
import { LarkPromptSettingsShape } from "./prompt-variables.js";
import {
  LarkChannelDomainSchema,
  LarkChannelStatusSchema,
  LarkChannelSubstituteSchema,
  LarkChannelTargetSchema,
} from "./types.js";

export const LarkBotApplicationStatusSchema = z.enum([
  "starting",
  "waiting_for_scan",
  "registering",
  "completed",
  "failed",
]);

export const LarkBotApplicationRequirementsSchema = z.object({
  tenantScopes: z.array(z.string()),
  userScopes: z.array(z.string()),
  events: z.array(z.string()),
  callbacks: z.array(z.string()),
});

export type LarkBotApplicationRequirements = z.infer<typeof LarkBotApplicationRequirementsSchema>;

export const LarkBotApplicationSchema = z.object({
  id: z.string(),
  status: LarkBotApplicationStatusSchema,
  qrUrl: z.string().nullable(),
  expiresAt: z.string().nullable(),
  message: z.string().nullable(),
  error: z.string().nullable(),
  botId: z.string().nullable(),
  appId: z.string().nullable(),
  domain: LarkChannelDomainSchema.nullable(),
  requirements: LarkBotApplicationRequirementsSchema.optional(),
});

export type LarkBotApplication = z.infer<typeof LarkBotApplicationSchema>;

export const LarkChannelGetStatusRequestSchema = z.object({
  type: z.literal("channel.lark.get_status.request"),
  requestId: z.string(),
});

export const LarkChannelGetStatusResponseSchema = z.object({
  type: z.literal("channel.lark.get_status.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelConfigureRequestSchema = z.object({
  ...LarkPromptSettingsShape,
  customPrompt: z.string().max(64000).optional(),
  type: z.literal("channel.lark.configure.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
  name: z.string().optional(),
  createNew: z.boolean().optional(),
  appId: z.string().min(1).optional(),
  appSecret: z.string().min(1).optional(),
  encryptKey: z.string().min(1).optional(),
  verificationToken: z.string().min(1).optional(),
  clearEncryptKey: z.boolean().optional(),
  clearVerificationToken: z.boolean().optional(),
  domain: LarkChannelDomainSchema.optional(),
  // COMPAT(larkReplyMode): optional for hosts and callers before v0.19.2; default thread.
  replyMode: LarkReplyModeSchema.optional(),
  // COMPAT(larkReplyMentionSender): omitted on wire means enabled at runtime.
  replyMentionSender: z.boolean().optional(),
  answerEvaluationEnabled: z.boolean().optional(),
  answerCardActions: LarkAnswerCardActionsSchema.optional(),
  // COMPAT(larkVoiceMessageToggle): added in v0.19.2; omitted means off, retain optional on wire.
  voiceMessageEnabled: z.boolean().optional(),
  // COMPAT(larkProgressMessages): omitted means off; retain optional on the wire.
  progressMessagesEnabled: z.boolean().optional(),
  autoArchiveAgent: z.boolean().optional(),
  autoDeleteAgent: z.boolean().optional(),
  autoArchiveDays: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  agentDock: LarkAgentDockSettingsSchema.optional(),
  target: LarkChannelTargetSchema.optional(),
  substitute: LarkChannelSubstituteSchema.optional(),
});

export const LarkChannelConfigureResponseSchema = z.object({
  type: z.literal("channel.lark.configure.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelApplyBotRequestSchema = z.object({
  type: z.literal("channel.lark.apply_bot.request"),
  requestId: z.string(),
  name: z.string().max(100).optional(),
  appId: z.string().min(1).optional(),
  botId: z.string().min(1).optional(),
});

export const LarkChannelApplyBotResponseSchema = z.object({
  type: z.literal("channel.lark.apply_bot.response"),
  payload: z.object({
    requestId: z.string(),
    application: LarkBotApplicationSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelGetBotApplicationRequestSchema = z.object({
  type: z.literal("channel.lark.get_bot_application.request"),
  requestId: z.string(),
  applicationId: z.string().min(1),
});

export const LarkChannelGetBotApplicationResponseSchema = z.object({
  type: z.literal("channel.lark.get_bot_application.response"),
  payload: z.object({
    requestId: z.string(),
    application: LarkBotApplicationSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelTestConnectionRequestSchema = z.object({
  type: z.literal("channel.lark.test_connection.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
});

export const LarkChannelTestConnectionResponseSchema = z.object({
  type: z.literal("channel.lark.test_connection.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelSetEnabledRequestSchema = z.object({
  type: z.literal("channel.lark.set_enabled.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
  enabled: z.boolean(),
});

export const LarkChannelSetEnabledResponseSchema = z.object({
  type: z.literal("channel.lark.set_enabled.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelApprovePairingRequestSchema = z.object({
  type: z.literal("channel.lark.approve_pairing.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
  code: z.string().min(1),
});

export const LarkChannelApprovePairingResponseSchema = z.object({
  type: z.literal("channel.lark.approve_pairing.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelRejectPairingRequestSchema = z.object({
  type: z.literal("channel.lark.reject_pairing.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
  code: z.string().min(1),
});

export const LarkChannelRejectPairingResponseSchema = z.object({
  type: z.literal("channel.lark.reject_pairing.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelRevokeUserRequestSchema = z.object({
  type: z.literal("channel.lark.revoke_user.request"),
  requestId: z.string(),
  botId: z.string().min(1).optional(),
  userId: z.string().min(1),
});

export const LarkChannelRevokeUserResponseSchema = z.object({
  type: z.literal("channel.lark.revoke_user.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelDeleteBotRequestSchema = z.object({
  type: z.literal("channel.lark.delete_bot.request"),
  requestId: z.string(),
  botId: z.string().min(1),
});

export const LarkChannelDeleteBotResponseSchema = z.object({
  type: z.literal("channel.lark.delete_bot.response"),
  payload: z.object({
    requestId: z.string(),
    status: LarkChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const LarkChannelStatusChangedMessageSchema = z.object({
  type: z.literal("channel.lark.status_changed"),
  payload: z.object({
    status: LarkChannelStatusSchema,
  }),
});
