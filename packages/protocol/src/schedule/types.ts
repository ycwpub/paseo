import { z } from "zod";
import { AgentProviderSchema } from "../provider-manifest.js";
import { ModelScenarioExecutionParametersSchema, type ModelCandidate } from "../model-scenarios.js";
import { ModelReviewConfigSchema, type ModelReviewConfig } from "../model-review.js";
import {
  ScheduleResultNotificationSchema,
  ScheduleNotificationReceiptSchema,
  type ScheduleResultNotification,
} from "./result-notifications.js";
import { TaskLockConfigSchema, type TaskLockConfig } from "../task-lock.js";

export const ScheduleStatusSchema = z.enum(["active", "paused", "completed"]);
export type ScheduleStatus = z.infer<typeof ScheduleStatusSchema>;

export const ScheduleCadenceSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("every"),
    everyMs: z.number().int().positive(),
  }),
  z.object({
    type: z.literal("cron"),
    expression: z.string().trim().min(1),
    timezone: z.string().trim().min(1).optional(),
  }),
]);
export type ScheduleCadence = z.infer<typeof ScheduleCadenceSchema>;

export const ScheduleModelScenarioParametersSchema = ModelScenarioExecutionParametersSchema.pick({
  models: true,
  speed: true,
  planMode: true,
}).extend({
  modelScenarioId: z.string().trim().min(1).max(200).nullable().optional(),
});

export const ScheduleNewAgentTargetConfigSchema = z.object({
  ...ScheduleModelScenarioParametersSchema.shape,
  provider: AgentProviderSchema,
  cwd: z.string().trim().min(1),
  modeId: z.string().trim().min(1).optional(),
  model: z.string().trim().min(1).optional(),
  thinkingOptionId: z.string().trim().min(1).optional(),
  archiveOnFinish: z.boolean().optional(),
  background: z.boolean().optional(),
  isolation: z.enum(["local", "worktree"]).optional(),
  assistantId: z.string().trim().min(1).optional(),
  title: z.string().trim().min(1).nullable().optional(),
  providerOptions: z.record(z.string(), z.json()).optional(),
  featureValues: z.record(z.string(), z.unknown()).optional(),
  approvalPolicy: z.string().trim().min(1).optional(),
  sandboxMode: z.enum(["read-only", "workspace-write", "danger-full-access"]).optional(),
  networkAccess: z.boolean().optional(),
  webSearch: z.boolean().optional(),
  systemPrompt: z.string().optional(),
  mcpServers: z.record(z.string(), z.unknown()).optional(),
  review: ModelReviewConfigSchema.nullable().optional(),
});

export const ScheduleBashTargetConfigSchema = z.object({
  cwd: z.string().trim().min(1),
  shell: z.string().trim().min(1).optional(),
  timeoutMs: z.number().int().positive().optional(),
});

export const ScheduleTargetSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("agent"),
    agentId: z.guid(),
  }),
  z.object({
    type: z.literal("new-agent"),
    config: ScheduleNewAgentTargetConfigSchema,
  }),
  z.object({
    type: z.literal("bash"),
    config: ScheduleBashTargetConfigSchema,
  }),
]);
export type ScheduleTarget = z.infer<typeof ScheduleTargetSchema>;

export const ScheduleRunConfigSnapshotSchema = z.object({
  name: z.string().nullable(),
  prompt: z.string().min(1),
  cadence: ScheduleCadenceSchema,
  target: ScheduleTargetSchema,
  maxRuns: z.number().int().positive().nullable(),
  expiresAt: z.string().nullable(),
  resultNotification: ScheduleResultNotificationSchema.nullable().optional(),
  taskLock: TaskLockConfigSchema.nullable().optional(),
});
export type ScheduleRunConfigSnapshot = z.infer<typeof ScheduleRunConfigSnapshotSchema>;

export const ScheduleRunSchema = z.object({
  id: z.string(),
  scheduledFor: z.string(),
  startedAt: z.string(),
  endedAt: z.string().nullable(),
  status: z.enum(["running", "succeeded", "failed"]),
  agentId: z.guid().nullable(),
  workspaceId: z.string().nullable().optional(),
  output: z.string().nullable(),
  error: z.string().nullable(),
  configSnapshot: ScheduleRunConfigSnapshotSchema.optional(),
  finalOutput: z.string().nullable().optional(),
  notification: ScheduleNotificationReceiptSchema.optional(),
});
export type ScheduleRun = z.infer<typeof ScheduleRunSchema>;

export const StoredScheduleSchema = z.object({
  id: z.string(),
  name: z.string().nullable(),
  prompt: z.string().min(1),
  cadence: ScheduleCadenceSchema,
  target: ScheduleTargetSchema,
  status: ScheduleStatusSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
  nextRunAt: z.string().nullable(),
  lastRunAt: z.string().nullable(),
  pausedAt: z.string().nullable(),
  expiresAt: z.string().nullable(),
  maxRuns: z.number().int().positive().nullable(),
  runs: z.array(ScheduleRunSchema),
  resultNotification: ScheduleResultNotificationSchema.nullable().optional(),
  taskLock: TaskLockConfigSchema.nullable().optional(),
});
export type StoredSchedule = z.infer<typeof StoredScheduleSchema>;

export const ScheduleSummarySchema = StoredScheduleSchema.omit({
  runs: true,
});
export type ScheduleSummary = z.infer<typeof ScheduleSummarySchema>;

export interface CreateScheduleInput {
  name?: string | null;
  prompt: string;
  cadence: ScheduleCadence;
  target: ScheduleTarget;
  maxRuns?: number | null;
  expiresAt?: string | null;
  runOnCreate?: boolean | null;
  resultNotification?: ScheduleResultNotification | null;
  taskLock?: TaskLockConfig | null;
}

export interface UpdateScheduleNewAgentConfig {
  modelScenarioId?: string | null;
  models?: ModelCandidate[] | null;
  speed?: string | null;
  planMode?: boolean | null;
  provider?: string;
  model?: string | null;
  modeId?: string | null;
  thinkingOptionId?: string | null;
  archiveOnFinish?: boolean;
  background?: boolean;
  isolation?: "local" | "worktree";
  assistantId?: string | null;
  cwd?: string;
  review?: ModelReviewConfig | null;
}

export interface UpdateScheduleBashConfig {
  cwd?: string;
  shell?: string | null;
  timeoutMs?: number | null;
}

export interface UpdateScheduleInput {
  id: string;
  resultNotification?: ScheduleResultNotification | null;
  taskLock?: TaskLockConfig | null;
  name?: string | null;
  prompt?: string;
  cadence?: ScheduleCadence;
  newAgentConfig?: UpdateScheduleNewAgentConfig;
  bashConfig?: UpdateScheduleBashConfig;
  maxRuns?: number | null;
  expiresAt?: string | null;
}

export interface ScheduleExecutionResult {
  agentId: string | null;
  output: string | null;
  finalOutput?: string | null;
}
