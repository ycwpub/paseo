import { z } from "zod";

/**
 * WeCom（企业微信 aibot）渠道的公开配置快照。
 * secret 绝不出现在这里，只通过 hasSecret 布尔表示是否已配置。
 */
export const WecomChannelConfigSchema = z.object({
  botId: z.string(),
  enabled: z.boolean(),
  hasSecret: z.boolean(),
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
});

export const WecomChannelSetConfigResponseSchema = z.object({
  type: z.literal("channel.wecom.set_config.response"),
  payload: z.object({
    requestId: z.string(),
    config: WecomChannelConfigSchema.nullable(),
    error: z.string().nullable(),
  }),
});
