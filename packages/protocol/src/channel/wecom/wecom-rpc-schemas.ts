import { z } from "zod";

/**
 * WeCom（企业微信 aibot）渠道的公开配置快照。
 * secret 绝不出现在这里，只通过 hasSecret 布尔表示是否已配置。
 */
export const WecomChannelConfigSchema = z.object({
  botId: z.string(),
  enabled: z.boolean(),
  hasSecret: z.boolean(),
  name: z.string().optional(),
  projectId: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  cwd: z.string().optional(),
  ownerUserId: z.string().optional(),
  allowedUsers: z.array(z.string()).optional(),
  verifiedAt: z.number().optional(),
});

export type WecomChannelConfig = z.infer<typeof WecomChannelConfigSchema>;

export const WecomChannelGetConfigRequestSchema = z.object({
  type: z.literal("channel.wecom.get_config.request"),
  requestId: z.string(),
});

export const WecomChannelGetConfigResponseSchema = z.object({
  type: z.literal("channel.wecom.get_config.response"),
  payload: z.object({
    requestId: z.string(),
    config: WecomChannelConfigSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const WecomChannelSetConfigRequestSchema = z.object({
  type: z.literal("channel.wecom.set_config.request"),
  requestId: z.string(),
  // 支持部分更新：只传需要变更的字段。secret 为明文入参，仅落私有文件。
  botId: z.string().min(1).optional(),
  secret: z.string().min(1).optional(),
  enabled: z.boolean().optional(),
  name: z.string().optional(),
  projectId: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  cwd: z.string().optional(),
  allowedUsers: z.array(z.string()).optional(),
});

export const WecomChannelSetConfigResponseSchema = z.object({
  type: z.literal("channel.wecom.set_config.response"),
  payload: z.object({
    requestId: z.string(),
    config: WecomChannelConfigSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const WecomApplicationOptionsSchema = z.object({
  name: z.string().optional(),
  projectId: z.string().optional(),
  provider: z.string().optional(),
  model: z.string().optional(),
  modeId: z.string().optional(),
  thinkingOptionId: z.string().optional(),
  cwd: z.string().optional(),
  existing: z.boolean().optional(),
});
export type WecomApplicationOptions = z.infer<typeof WecomApplicationOptionsSchema>;

export const WecomBotApplicationSchema = z.object({
  id: z.string(),
  status: z.enum([
    "starting",
    "waiting_scan",
    "verifying",
    "needs_pairing",
    "saving",
    "connecting",
    "completed",
    "failed",
    "cancelled",
    "expired",
  ]),
  qrUrl: z.string().nullable(),
  expiresAt: z.number().nullable(),
  pairingCode: z.string().nullable(),
  botId: z.string().nullable(),
  ownerUserId: z.string().nullable(),
  saved: z.boolean(),
  retryable: z.boolean(),
  message: z.string(),
  error: z.string().nullable(),
});
export type WecomBotApplication = z.infer<typeof WecomBotApplicationSchema>;

export const WecomChannelStatusSchema = z.object({
  state: z.enum([
    "disabled",
    "unconfigured",
    "needs_pairing",
    "connecting",
    "connected",
    "reconnecting",
    "failed",
  ]),
  message: z.string(),
  error: z.string().nullable(),
  botId: z.string().nullable(),
});
export type WecomChannelStatus = z.infer<typeof WecomChannelStatusSchema>;

const applicationPayload = z.object({
  requestId: z.string(),
  application: WecomBotApplicationSchema.nullable(),
  error: z.string().nullable(),
});
const applicationRequest = z.object({ requestId: z.string(), applicationId: z.string().min(1) });
export const WecomChannelApplyBotRequestSchema = WecomApplicationOptionsSchema.extend({
  type: z.literal("channel.wecom.apply_bot.request"),
  requestId: z.string(),
});
export const WecomChannelApplyBotResponseSchema = z.object({
  type: z.literal("channel.wecom.apply_bot.response"),
  payload: applicationPayload,
});
export const WecomChannelGetBotApplicationRequestSchema = applicationRequest.extend({
  type: z.literal("channel.wecom.get_bot_application.request"),
});
export const WecomChannelGetBotApplicationResponseSchema = z.object({
  type: z.literal("channel.wecom.get_bot_application.response"),
  payload: applicationPayload,
});
export const WecomChannelCancelBotApplicationRequestSchema = applicationRequest.extend({
  type: z.literal("channel.wecom.cancel_bot_application.request"),
});
export const WecomChannelCancelBotApplicationResponseSchema = z.object({
  type: z.literal("channel.wecom.cancel_bot_application.response"),
  payload: applicationPayload,
});
export const WecomChannelRetryBotApplicationRequestSchema = applicationRequest.extend({
  type: z.literal("channel.wecom.retry_bot_application.request"),
});
export const WecomChannelRetryBotApplicationResponseSchema = z.object({
  type: z.literal("channel.wecom.retry_bot_application.response"),
  payload: applicationPayload,
});
export const WecomChannelGetStatusRequestSchema = z.object({
  type: z.literal("channel.wecom.get_status.request"),
  requestId: z.string(),
});
export const WecomChannelGetStatusResponseSchema = z.object({
  type: z.literal("channel.wecom.get_status.response"),
  payload: z.object({
    requestId: z.string(),
    status: WecomChannelStatusSchema.nullable(),
    error: z.string().nullable(),
  }),
});

export const WecomOnboardingInboundSchemas = [
  WecomChannelApplyBotRequestSchema,
  WecomChannelGetBotApplicationRequestSchema,
  WecomChannelCancelBotApplicationRequestSchema,
  WecomChannelRetryBotApplicationRequestSchema,
  WecomChannelGetStatusRequestSchema,
] as const;
export const WecomOnboardingOutboundSchemas = [
  WecomChannelApplyBotResponseSchema,
  WecomChannelGetBotApplicationResponseSchema,
  WecomChannelCancelBotApplicationResponseSchema,
  WecomChannelRetryBotApplicationResponseSchema,
  WecomChannelGetStatusResponseSchema,
] as const;
