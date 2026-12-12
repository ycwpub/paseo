import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import { nativeLarkConfigSchema } from "@getpaseo/plugin";

export const KEEP_SECRET = "__KEEP_SECRET__";
export const notificationKindSchema = z.enum([
  "completed",
  "failed",
  "waiting_approval",
  "notify",
  "canceled",
]);
export const notificationEventSchema = z.object({
  id: z.string(),
  agentId: z.string(),
  turnId: z.string().nullable(),
  title: z.string().max(500),
  text: z.string().max(10000),
  kind: notificationKindSchema,
  origin: z.enum(["normal", "scheduled", "internal", "subtask"]),
  durationMs: z.number().nonnegative().optional(),
  at: z.number(),
  urgent: z.boolean().default(false),
  ask: z.boolean().default(false),
  batchCount: z.number().int().positive().default(1),
});
export type NotificationEvent = z.infer<typeof notificationEventSchema>;
export const webhookSchema = z.object({
  id: z.string().min(1).max(100),
  name: z.string().max(100).default("Webhook"),
  enabled: z.boolean().default(true),
  preset: z
    .enum(["generic", "lark", "dingtalk", "wecom", "bark", "ntfy", "slack", "discord"])
    .default("generic"),
  url: z
    .string()
    .max(2048)
    .refine((value) => {
      try {
        const u = new URL(value);
        return ["http:", "https:"].includes(u.protocol) && !u.username && !u.password;
      } catch {
        return false;
      }
    }, "地址必须是无用户名密码的 HTTP(S) URL"),
  headers: z
    .record(
      z.string().regex(/^[!#$%&'*+.^_`|~0-9a-zA-Z-]+$/),
      z
        .string()
        .max(2000)
        .refine((s) => !/[\r\n]/.test(s)),
    )
    .default({}),
  secret: z.string().max(512).default(""),
  timeoutMs: z.number().int().min(100).max(30000).default(8000),
  retries: z.number().int().min(0).max(3).default(1),
  events: z
    .array(notificationKindSchema)
    .default(["completed", "failed", "waiting_approval", "notify"]),
});
export type WebhookConfig = z.infer<typeof webhookSchema>;
export const commandSchema = z.object({
  enabled: z.boolean().default(false),
  executable: z.string().max(2000).default(""),
  args: z.array(z.string().max(2000)).max(40).default([]),
  timeoutMs: z.number().int().min(100).max(30000).default(10000),
});
export const notificationConfigSchema = z.object({
  enabled: z.boolean().default(true),
  native: z.boolean().default(true),
  lark: nativeLarkConfigSchema.default(nativeLarkConfigSchema.parse({})),
  completed: z.boolean().default(true),
  failed: z.boolean().default(true),
  waitingApproval: z.boolean().default(true),
  normal: z.boolean().default(true),
  subtasks: z.boolean().default(false),
  scheduled: z.enum(["all", "failed_only", "off"]).default("failed_only"),
  minDurationMs: z.number().int().min(0).max(3600000).default(10000),
  batchWindowMs: z.number().int().min(0).max(30000).default(3000),
  cooldownMs: z.number().int().min(0).max(3600000).default(10000),
  approvalCooldownMs: z.number().int().min(0).max(3600000).default(30000),
  remoteOnlyWhenAway: z.boolean().default(false),
  awayAfterMs: z.number().int().min(1000).max(3600000).default(30000),
  webhooks: z.array(webhookSchema).max(20).default([]),
  command: commandSchema.default(commandSchema.parse({})),
});
export type NotificationConfig = z.infer<typeof notificationConfigSchema>;
export const deliverySchema = z.object({
  channel: z.string(),
  eventId: z.string(),
  ok: z.boolean(),
  at: z.number(),
  attempts: z.number(),
  durationMs: z.number(),
  statusCode: z.number().optional(),
  error: z.string().optional(),
  detail: z.string().optional(),
});
export type DeliveryStatus = z.infer<typeof deliverySchema>;
export const notificationSnapshotSchema = z.object({
  config: notificationConfigSchema,
  deliveries: z.array(deliverySchema),
  pending: z.number(),
  commandFingerprint: z.string(),
  commandConfirmationPath: z.string(),
  limitations: z.array(z.string()),
});
export type NotificationSnapshot = z.infer<typeof notificationSnapshotSchema>;
export const notificationsGet = defineRpc({
  name: "notifications.get",
  input: z.object({}),
  output: notificationSnapshotSchema,
});
export const notificationConfigPatchSchema = notificationConfigSchema.partial().extend({
  webhooks: z
    .array(
      webhookSchema.extend({
        secret: webhookSchema.shape.secret.removeDefault().optional(),
        headers: webhookSchema.shape.headers.removeDefault().optional(),
      }),
    )
    .max(20)
    .optional(),
});
export const notificationsSave = defineRpc({
  name: "notifications.save",
  input: notificationConfigPatchSchema,
  output: notificationSnapshotSchema,
});
export const notificationsManual = defineRpc({
  name: "notifications.manual",
  input: z.object({
    text: z.string().min(1).max(10000),
    agentId: z.string().default(""),
    urgent: z.boolean().default(false),
    ask: z.boolean().default(false),
  }),
  output: z.object({ status: z.string() }),
});
export const notificationsTest = defineRpc({
  name: "notifications.test",
  input: z.object({ channel: z.string() }),
  output: deliverySchema,
});
export const notificationsPresence = defineRpc({
  name: "notifications.presence",
  input: z.object({
    clientId: z.string().min(1).max(100),
    focused: z.boolean(),
  }),
  output: z.object({ accepted: z.boolean() }),
});
export const notificationsChanged = defineSubscription({
  name: "notifications.changed",
  input: z.object({}),
  event: notificationSnapshotSchema,
});
