import { z } from "zod";

const ids = z.array(z.string().trim().min(1).max(256)).max(500).default([]);
export const LarkAccessPolicySchema = z.object({
  allowedOpenIds: ids,
  allowedEmails: z.array(z.string().email()).max(500).default([]),
  allowedBotOpenIds: ids,
  peerBotsAllowed: z.boolean().default(true),
  highRiskAllowedOpenIds: ids,
  highRiskAllowedEmails: z.array(z.string().email()).max(500).default([]),
  highRiskPattern: z.string().max(1024).default(""),
  gateEnabled: z.boolean().default(false),
  softGateEnabled: z.boolean().default(true),
  hardGateEnabled: z.boolean().default(true),
});
export type LarkAccessPolicy = z.infer<typeof LarkAccessPolicySchema>;

export const LarkTurnSyncPolicySchema = z.object({
  enabled: z.boolean().default(true),
  sources: z
    .object({
      web: z.boolean().default(true),
      supervision: z.boolean().default(true),
      schedule: z.boolean().default(true),
      maintenance: z.boolean().default(false),
    })
    .prefault({}),
  filterSilentSchedule: z.boolean().default(true),
});
export type LarkTurnSyncPolicy = z.infer<typeof LarkTurnSyncPolicySchema>;

export const LarkAgentDockSettingsSchema = z.object({
  // Omitted preserves Paseo's existing automatic-topic routing.
  sessionScope: z.enum(["user", "chat"]).optional(),
  regexRules: z
    .array(
      z.object({
        id: z.string().min(1).max(128),
        chatId: z.string().min(1).max(256),
        enabled: z.boolean().default(true),
        pattern: z.string().min(1).max(1024),
        flags: z
          .string()
          .regex(/^[imsu]*$/)
          .default("i"),
        promptTemplate: z.string().min(1).max(16000),
        replyMode: z.enum(["thread", "main"]).default("thread"),
        threadPolicy: z.enum(["first_only", "every_match"]).default("first_only"),
        ignoreBots: z.boolean().default(true),
        ignoredSenderIds: ids,
      }),
    )
    .max(100)
    .default([]),
  personalReactions: z
    .array(
      z.object({
        accountId: z.string().min(1).max(256),
        enabled: z.boolean().default(false),
        emoji: z.string().min(1).max(32).default("THUMBSUP"),
        route: z.enum(["ask", "main", "independent"]).default("ask"),
        ignoreBots: z.boolean().default(true),
      }),
    )
    .max(50)
    .default([]),
  sideConversation: z
    .object({
      enabled: z.boolean().default(true),
      prefix: z.string().trim().min(1).max(32).default("/btw"),
      targetMode: z.enum(["follow_current", "custom_provider"]).default("follow_current"),
      provider: z.string().trim().min(1).max(200).optional(),
      model: z.string().trim().min(1).max(200).optional(),
      thinkingOptionId: z.string().trim().min(1).max(200).optional(),
    })
    .prefault({}),
  groupTools: z
    .object({ enabled: z.boolean().default(false), allowSend: z.boolean().default(false) })
    .prefault({}),
  access: LarkAccessPolicySchema.prefault({}),
  reactionConfirmation: z
    .object({
      enabled: z.boolean().default(true),
      targetScope: z.enum(["pending_only", "bot_messages"]).default("bot_messages"),
      confirmEmojis: z
        .array(z.string().min(1).max(32))
        .max(32)
        .default(["DONE", "THUMBSUP", "OK", "CheckMark"]),
      rejectEmojis: z
        .array(z.string().min(1).max(32))
        .max(32)
        .default(["CrossMark", "CROSS", "NO", "ThumbsDown"]),
      ackReply: z.boolean().default(true),
    })
    .prefault({}),
  turnSync: LarkTurnSyncPolicySchema.prefault({}),
  trace: z
    .object({
      limit: z.number().int().min(0).max(200).default(20),
      maxBytes: z.number().int().min(0).max(28000).default(12000),
      hideOnComplete: z.boolean().default(true),
      quietReply: z.boolean().default(false),
      mentionOnProgress: z.boolean().default(false),
    })
    .prefault({}),
});
export type LarkAgentDockSettings = z.infer<typeof LarkAgentDockSettingsSchema>;
