import { z } from "zod";
import { LarkTaskIdentitySchema, LarkTaskIdentitySnapshotSchema } from "./task-identity.js";

export const LarkReminderSenderSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bot"), botId: z.string().min(1).optional() }),
  z.object({ type: z.literal("user"), accountId: z.string().min(1) }),
]);
export type LarkReminderSender = z.infer<typeof LarkReminderSenderSchema>;

export const LarkReminderDirectoryBindingSchema = z.object({
  identity: LarkTaskIdentitySchema,
  chatId: z.string(),
  targetOpenIds: z.array(z.string().min(1)).max(50),
});

export function larkReminderIdentity(config: {
  botId: string;
  sender: LarkReminderSender;
}): z.infer<typeof LarkTaskIdentitySchema> {
  return config.sender.type === "user"
    ? config.sender
    : { type: "bot", botId: config.sender.botId ?? config.botId };
}

export function assertLarkReminderAudience(config: {
  botId: string;
  sender: LarkReminderSender;
  chatId: string;
  targetOpenIds: string[];
  identityBindings?: z.infer<typeof LarkReminderDirectoryBindingSchema>[];
}): void {
  const check = (
    identity: z.infer<typeof LarkTaskIdentitySchema>,
    chatId: string,
    ids: string[],
  ) => {
    if (identity.type === "user") {
      if (!/^\d+$/u.test(chatId) || ids.some((id) => !/^\d+$/u.test(id)))
        throw new Error("用户身份必须使用该账号的数字会话和用户 ID");
    } else if (!identity.botId || /^\d+$/u.test(chatId) || ids.some((id) => /^\d+$/u.test(id))) {
      throw new Error("机器人身份必须使用机器人群聊和用户 Open ID");
    }
  };
  check(larkReminderIdentity(config), config.chatId, config.targetOpenIds);
  for (const binding of config.identityBindings ?? []) {
    if (binding.chatId) check(binding.identity, binding.chatId, binding.targetOpenIds);
  }
}

export const LarkReminderStatusSchema = z.enum(["active", "paused", "completed", "error"]);
export type LarkReminderStatus = z.infer<typeof LarkReminderStatusSchema>;

export const LarkReminderReplySchema = z.object({
  messageId: z.string(),
  openId: z.string(),
  displayName: z.string(),
  text: z.string(),
  repliedAt: z.string(),
});
export type LarkReminderReply = z.infer<typeof LarkReminderReplySchema>;

export const LarkReminderSchema = z.object({
  id: z.string(),
  name: z.string(),
  botId: z.string(),
  chatId: z.string(),
  targetOpenIds: z.array(z.string().min(1)).min(1),
  message: z.string().min(1),
  frequencySeconds: z.number().int().min(60),
  sender: LarkReminderSenderSchema,
  identityBindings: z.array(LarkReminderDirectoryBindingSchema).max(100).optional(),
  identity: LarkTaskIdentitySnapshotSchema.optional(),
  revision: z.string().optional(),
  delivery: z
    .object({
      requestId: z.string().min(1),
      status: z.enum(["sending", "sent", "unknown"]),
      messageId: z.string().nullable(),
    })
    .optional(),
  status: LarkReminderStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  lastSentAt: z.string().nullable(),
  nextRunAt: z.string().nullable(),
  sendCount: z.number().int().nonnegative(),
  lastError: z.string().nullable(),
  reply: LarkReminderReplySchema.nullable(),
});
export type LarkReminder = z.infer<typeof LarkReminderSchema>;

export const LarkReminderCreateInputSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  botId: z.string().trim().default(""),
  chatId: z.string().trim().min(1),
  targetOpenIds: z.array(z.string().trim().min(1)).min(1).max(50),
  message: z.string().trim().min(1).max(3_000),
  frequencySeconds: z
    .number()
    .int()
    .min(60)
    .max(30 * 24 * 60 * 60),
  sender: LarkReminderSenderSchema,
  identityBindings: z.array(LarkReminderDirectoryBindingSchema).max(100).optional(),
  enabled: z.boolean().default(true),
});
export type LarkReminderCreateInput = z.infer<typeof LarkReminderCreateInputSchema>;

export const LarkReminderUpdateInputSchema = LarkReminderCreateInputSchema.omit({
  enabled: true,
});
export type LarkReminderUpdateInput = z.infer<typeof LarkReminderUpdateInputSchema>;
