import { z } from "zod";
import { LarkRuleTreeConfigShape } from "./rule-tree.js";

export const LarkTaskIdentitySchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("bot"), botId: z.string().min(1) }),
  z.object({ type: z.literal("user"), accountId: z.string().min(1) }),
]);
export type LarkTaskIdentity = z.infer<typeof LarkTaskIdentitySchema>;

export const LarkTaskReplyChatBindingSchema = z.object({
  sourceChatId: z.string().min(1),
  destinationChatId: z.string().min(1),
  readIdentity: LarkTaskIdentitySchema.optional(),
  replyIdentity: LarkTaskIdentitySchema.optional(),
});
export type LarkTaskReplyChatBinding = z.infer<typeof LarkTaskReplyChatBindingSchema>;

export const LarkTaskDirectoryBindingSchema = z.object({
  identity: LarkTaskIdentitySchema,
  ...LarkRuleTreeConfigShape,
  listenChats: z.array(z.string().min(1)).max(200).optional(),
  replyChatBindings: z.array(LarkTaskReplyChatBindingSchema).max(200).optional(),
});
export type LarkTaskDirectoryBinding = z.infer<typeof LarkTaskDirectoryBindingSchema>;

export const LarkTaskIdentityConfigShape = {
  readIdentity: LarkTaskIdentitySchema.optional(),
  replyIdentity: LarkTaskIdentitySchema.optional(),
  identityBindings: z.array(LarkTaskDirectoryBindingSchema).max(100).optional(),
  listenChats: z.array(z.string().min(1)).max(200).optional(),
  replyChatBindings: z.array(LarkTaskReplyChatBindingSchema).max(200).optional(),
  triggerPrefix: z.string().trim().max(100).optional(),
  replyMode: z.enum(["direct", "quote", "thread"]).optional(),
  replyInTopic: z.boolean().optional(),
  sendMode: z.enum(["auto", "review"]).optional(),
};

export const LarkTaskIdentitySnapshotSchema = z.object({
  read: LarkTaskIdentitySchema,
  reply: LarkTaskIdentitySchema,
  configUpdatedAt: z.string(),
  readAccountVersion: z.number().int().positive().optional(),
  replyAccountVersion: z.number().int().positive().optional(),
  readUserId: z.string().optional(),
  replyUserId: z.string().optional(),
  readRegion: z.enum(["feishu", "lark"]).optional(),
  replyRegion: z.enum(["feishu", "lark"]).optional(),
  readBotCredentialFingerprint: z.string().optional(),
  replyBotCredentialFingerprint: z.string().optional(),
});
export type LarkTaskIdentitySnapshot = z.infer<typeof LarkTaskIdentitySnapshotSchema>;

export const LarkTaskIdentityDeliverySchema = z.object({
  requestId: z.string().min(1),
  chatId: z.string().min(1),
  body: z.string(),
  status: z.enum(["review", "sending", "sent", "unknown", "discarded"]),
  messageId: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});
export type LarkTaskIdentityDelivery = z.infer<typeof LarkTaskIdentityDeliverySchema>;

export const LarkTaskIdentityTaskShape = {
  identity: LarkTaskIdentitySnapshotSchema.optional(),
  identityDelivery: LarkTaskIdentityDeliverySchema.optional(),
};

export function larkTaskIdentityKey(identity: LarkTaskIdentity): string {
  return identity.type === "bot" ? `bot:${identity.botId}` : `user:${identity.accountId}`;
}

export function assertLarkTaskIdentityPair(
  read: LarkTaskIdentity,
  reply: LarkTaskIdentity,
  allowBotReply = false,
): void {
  if (larkTaskIdentityKey(read) === larkTaskIdentityKey(reply)) return;
  if (allowBotReply && read.type === "user" && reply.type === "bot") return;
  throw new Error("读取与回答必须使用同一身份；仅替身模式支持用户读取、机器人回答");
}

export function resolveLarkTaskIdentities(config: {
  botId: string;
  readIdentity?: LarkTaskIdentity;
  replyIdentity?: LarkTaskIdentity;
}): { read: LarkTaskIdentity; reply: LarkTaskIdentity } {
  // COMPAT(larkTaskIdentities): added in v0.19.2, remove after 2027-12-12 once hosts store selectors.
  const read = config.readIdentity ?? { type: "bot" as const, botId: config.botId };
  return { read, reply: config.replyIdentity ?? read };
}
