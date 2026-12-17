import { z } from "zod";
import { LarkAnswerCardActionsSchema } from "./answer-card-actions.js";
import { LarkChannelTargetSchema } from "./types.js";
import { LarkReplyModeSchema } from "./reply-mode.js";
import { LarkPromptSettingsShape } from "./prompt-variables.js";
import {
  LarkTaskIdentitySchema,
  LarkTaskIdentitySnapshotSchema,
  LarkTaskIdentityDeliverySchema,
} from "./task-identity.js";

export const DEFAULT_LARK_COMMAND_REPLY_SIGNATURE = "【机器人代答】";

export const LarkCommandConfigCreateInputSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000),
  botId: z.string().min(1).optional(),
  identity: LarkTaskIdentitySchema.optional(),
  command: z.string().min(1),
  enabled: z.boolean(),
  target: LarkChannelTargetSchema,
  targetMode: z.enum(["inherit", "custom"]).optional(),
  replyMode: LarkReplyModeSchema.optional(),
  replyMentionSender: z.boolean().optional(),
  replySignature: z.string().max(1000).optional(),
  voiceMessageEnabled: z.boolean().optional(),
  answerEvaluationEnabled: z.boolean().optional(),
  // COMPAT(larkTaskAnswerCardActions): added in v0.19.2; missing/null inherits the bot.
  answerCardActions: LarkAnswerCardActionsSchema.nullable().optional(),
  autoArchiveAgent: z.boolean().optional(),
  autoDeleteAgent: z.boolean().optional(),
  autoArchiveDays: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
  prompt: z.string().max(64000),
  processingType: z.enum(["ai", "bash"]).optional(),
  bashScript: z.string().max(64000).optional(),
  ...LarkPromptSettingsShape,
});
export type LarkCommandConfigCreateInput = z.infer<typeof LarkCommandConfigCreateInputSchema>;

export const LarkCommandConfigUpdateInputSchema = LarkCommandConfigCreateInputSchema.partial();
export type LarkCommandConfigUpdateInput = z.infer<typeof LarkCommandConfigUpdateInputSchema>;

export const LarkCommandConfigSchema = LarkCommandConfigCreateInputSchema.extend({
  id: z.string().min(1),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type LarkCommandConfig = z.infer<typeof LarkCommandConfigSchema>;

export const LarkCommandAttachmentSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("image"), imageKey: z.string().min(1), name: z.string().optional() }),
  z.object({
    type: z.enum(["file", "audio", "media"]),
    fileKey: z.string().min(1),
    name: z.string().optional(),
  }),
]);
export type LarkCommandAttachment = z.infer<typeof LarkCommandAttachmentSchema>;

export const LarkCommandExecutionCreateInputSchema = z.object({
  configId: z.string().min(1),
  messageId: z.string().min(1),
  request: z.string(),
  attachments: z.array(LarkCommandAttachmentSchema),
  chatId: z.string().min(1),
  chatName: z.string().nullable(),
  rootId: z.string().nullable(),
  threadId: z.string().nullable(),
  senderOpenId: z.string().nullable(),
  senderName: z.string().nullable(),
  identity: LarkTaskIdentitySnapshotSchema.optional(),
  identityDelivery: LarkTaskIdentityDeliverySchema.optional(),
});
export type LarkCommandExecutionCreateInput = z.infer<typeof LarkCommandExecutionCreateInputSchema>;

export const LarkCommandExecutionStatusSchema = z.enum([
  "pending",
  "paused",
  "running",
  "completed",
  "failed",
  "cancelled",
]);
export type LarkCommandExecutionStatus = z.infer<typeof LarkCommandExecutionStatusSchema>;

export const LarkCommandExecutionUpdateInputSchema = z.object({
  status: LarkCommandExecutionStatusSchema.optional(),
  agentId: z.string().nullable().optional(),
  result: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
  startedAt: z.string().nullable().optional(),
  completedAt: z.string().nullable().optional(),
  replyMessageId: z.string().nullable().optional(),
  identityDelivery: LarkTaskIdentityDeliverySchema.optional(),
  bashResult: z
    .object({ stdout: z.string(), stderr: z.string(), exitCode: z.number().int().nullable() })
    .optional(),
});
export type LarkCommandExecutionUpdateInput = z.infer<typeof LarkCommandExecutionUpdateInputSchema>;

export const LarkCommandExecutionSchema = LarkCommandExecutionCreateInputSchema.extend({
  id: z.string().min(1),
  configurationSnapshot: LarkCommandConfigSchema,
  status: LarkCommandExecutionStatusSchema,
  agentId: z.string().nullable(),
  result: z.string().nullable(),
  error: z.string().nullable(),
  startedAt: z.string().nullable(),
  completedAt: z.string().nullable(),
  replyMessageId: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  bashResult: LarkCommandExecutionUpdateInputSchema.shape.bashResult,
});
export type LarkCommandExecution = z.infer<typeof LarkCommandExecutionSchema>;
