import { z } from "zod";
import { LarkRuleTreeSchema } from "../lark/rule-tree.js";
import {
  WecomApplicationOptionsSchema,
  WecomBotApplicationSchema,
  WecomChannelConfigSchema,
  WecomChannelStatusSchema,
  type WecomBotApplication,
} from "./wecom-rpc-schemas.js";

const id = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9_-]+$/);
const user = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[^\s\p{Cc}*]+$/u);
// Reuse the bounded transform so AOT does not exponentially inline recursive branches.
export const WecomAutomationRuleTreeSchema = LarkRuleTreeSchema.refine((tree) => {
  const pending = [tree];
  while (pending.length) {
    const node = pending.pop()!;
    if (!id.safeParse(node.id).success) return false;
    if (node.type !== "leaf") pending.push(...node.children);
  }
  return true;
}, "Rule trees require valid node identifiers");

export const WecomEditableBotConfigSchema = z.object({
  botId: user.optional(),
  secret: z.string().min(1).max(4096).optional(),
  enabled: z.boolean().optional(),
  name: z.string().max(64).optional(),
  projectId: z.string().max(200).optional(),
  provider: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  modeId: z.string().max(200).optional(),
  thinkingOptionId: z.string().max(200).optional(),
  cwd: z.string().max(4096).optional(),
  allowedUsers: z.array(user).max(100).optional(),
});
export const WecomManagedBotSchema = z.object({
  botKey: id,
  config: WecomChannelConfigSchema,
  status: WecomChannelStatusSchema,
});
export type WecomManagedBot = z.infer<typeof WecomManagedBotSchema>;
export const WecomAutomationTaskSchema = z.object({
  id,
  botKey: id,
  kind: z.enum(["proxy", "group"]),
  name: z.string().min(1).max(200),
  enabled: z.boolean(),
  prompt: z.string().min(1).max(100000),
  whitelist: WecomAutomationRuleTreeSchema.optional(),
  blacklist: WecomAutomationRuleTreeSchema.optional(),
  projectId: z.string().max(200).optional(),
  provider: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  modeId: z.string().max(200).optional(),
  thinkingOptionId: z.string().max(200).optional(),
});
export type WecomAutomationTask = z.infer<typeof WecomAutomationTaskSchema>;
export const WecomAutomationLogSchema = z.object({
  id,
  taskId: id,
  botKey: id,
  messageId: z.string(),
  conversationId: z.string(),
  chatType: z.enum(["single", "group"]),
  text: z.string(),
  userId: z.string(),
  agentId: z.string().nullable(),
  status: z.enum(["running", "completed", "failed", "skipped", "cancelled"]),
  error: z.string().nullable(),
  createdAt: z.number().finite().nonnegative(),
  updatedAt: z.number().finite().nonnegative(),
});
export type WecomAutomationLog = z.infer<typeof WecomAutomationLogSchema>;
export const WecomManagementOperationSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("list") }),
  z.object({
    action: z.literal("saveBot"),
    botKey: id.optional(),
    config: WecomEditableBotConfigSchema,
  }),
  z.object({ action: z.literal("deleteBot"), botKey: id }),
  z.object({
    action: z.literal("apply"),
    botKey: id.optional(),
    options: WecomApplicationOptionsSchema,
  }),
  z.object({
    action: z.literal("application"),
    applicationId: id,
    command: z.enum(["get", "retry", "cancel"]),
  }),
  z.object({ action: z.literal("saveTask"), task: WecomAutomationTaskSchema }),
  z.object({ action: z.literal("deleteTask"), taskId: id }),
  z.object({ action: z.literal("listTasks"), botKey: id.optional() }),
  z.object({ action: z.literal("listLogs"), taskId: id.optional() }),
]);
export type WecomManagementOperation = z.infer<typeof WecomManagementOperationSchema>;
const SnapshotSchema = z.object({
  requestId: z.string(),
  error: z.string().nullable(),
  bots: z.array(WecomManagedBotSchema),
  tasks: z.array(WecomAutomationTaskSchema),
  logs: z.array(WecomAutomationLogSchema),
  application: WecomBotApplicationSchema.nullable(),
});
export interface WecomManagementSnapshot {
  requestId: string;
  error: string | null;
  bots: WecomManagedBot[];
  tasks: WecomAutomationTask[];
  logs: WecomAutomationLog[];
  application: WecomBotApplication | null;
}
export const WecomManagementSnapshotSchema: z.ZodType<WecomManagementSnapshot> = SnapshotSchema;
export const WecomChannelManageRequestSchema = z.object({
  type: z.literal("channel.wecom.manage.request"),
  requestId: z.string().min(1),
  operation: WecomManagementOperationSchema,
});
export const WecomChannelManageResponseSchema = z.object({
  type: z.literal("channel.wecom.manage.response"),
  payload: WecomManagementSnapshotSchema,
});
