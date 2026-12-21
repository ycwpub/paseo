import { z } from "zod";
import {
  DiskCleanupScanSchema,
  SystemInspectionSchema,
  SystemProcessActions,
} from "./system-processes.js";

export const ProcessIdSchema = z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/);
export const ProcessConfigSchema = z.object({
  id: ProcessIdSchema.optional(),
  name: z.string().min(1).max(200),
  command: z.string().min(1).max(16384),
  executable: z.string().min(1).optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  healthUrl: z.string().url().optional(),
  autoStart: z.boolean(),
  autoRestart: z.boolean(),
  kind: z.enum(["command", "ferry"]),
  stopCommand: z.string().min(1).optional(),
  statusCommand: z.string().min(1).optional(),
  env: z
    .record(
      z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
      z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
    )
    .optional(),
  startupTimeoutMs: z.number().int().min(100).max(300000),
  stopTimeoutMs: z.number().int().min(100).max(300000),
});
export const ProcessSnapshotSchema = z.object({
  id: ProcessIdSchema,
  config: ProcessConfigSchema,
  status: z.enum([
    "stopped",
    "starting",
    "running",
    "stopping",
    "failed",
    "restarting",
    "paused",
    "external",
    "unknown",
  ]),
  pid: z.number().int().positive().nullable(),
  startedAt: z.string().nullable(),
  checkedAt: z.string(),
  portStatus: z.enum(["free", "listening", "occupied", "unknown"]),
  healthStatus: z.enum(["healthy", "unhealthy", "disabled", "unchecked", "unknown"]),
  restartCount: z.number().int().nonnegative(),
  error: z.string().nullable(),
});
export const ProcessEventSchema = z.object({
  at: z.string(),
  type: z.string(),
  message: z.string(),
});
export const ProcessManagementActionSchema = z.discriminatedUnion("type", [
  ...SystemProcessActions,
  z.object({ type: z.literal("list"), subscribe: z.boolean().optional() }),
  z.object({ type: z.literal("save"), config: ProcessConfigSchema }),
  ...(["remove", "start", "stop", "restart", "takeover"] as const).map((type) =>
    z.object({ type: z.literal(type), id: ProcessIdSchema }),
  ),
  z.object({
    type: z.literal("logs"),
    id: ProcessIdSchema,
    cursor: z.string().optional(),
    limit: z.number().int().min(1).max(1000).optional(),
    stream: z.enum(["all", "stdout", "stderr"]).optional(),
    since: z.string().datetime().optional(),
    eventCursor: z.string().optional(),
    eventLimit: z.number().int().min(1).max(1000).optional(),
    eventType: z.string().optional(),
  }),
]);
export const ProcessManagementResultSchema = z.object({
  system: SystemInspectionSchema.optional(),
  diskScan: DiskCleanupScanSchema.optional(),
  processes: z.array(ProcessSnapshotSchema),
  logs: z.string().optional(),
  events: z.array(ProcessEventSchema).optional(),
  cursor: z.string().nullable().optional(),
  eventCursor: z.string().nullable().optional(),
  subscriptionId: z.string().optional(),
  capabilities: z.object({
    systemProcesses: z.boolean().optional(),
    autoStart: z.boolean(),
    platform: z.string(),
    ferry: z
      .object({ autoStart: z.boolean(), autoRestart: z.boolean(), recoveryPolicy: z.string() })
      .optional(),
  }),
});
export const ProcessManagementRequestSchema = z.object({
  type: z.literal("process_management.manage.request"),
  requestId: z.string(),
  action: ProcessManagementActionSchema,
});
export const ProcessManagementResponseSchema = z.object({
  type: z.literal("process_management.manage.response"),
  payload: z.object({
    requestId: z.string(),
    result: ProcessManagementResultSchema.nullable(),
    error: z.string().nullable(),
  }),
});
export const ProcessManagementChangedSchema = z.object({
  type: z.literal("process_management.changed"),
  payload: z.object({ subscriptionId: z.string(), result: ProcessManagementResultSchema }),
});
export type ProcessConfig = z.infer<typeof ProcessConfigSchema>;
export type ProcessSnapshot = z.infer<typeof ProcessSnapshotSchema>;
export type ProcessEvent = z.infer<typeof ProcessEventSchema>;
export type ProcessManagementAction = z.infer<typeof ProcessManagementActionSchema>;
export type ProcessManagementResult = z.infer<typeof ProcessManagementResultSchema>;
