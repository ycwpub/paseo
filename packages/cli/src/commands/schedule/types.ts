import type { DaemonClient } from "@getpaseo/client";
import type { ScheduleTarget as StoredScheduleTarget } from "@getpaseo/protocol/schedule/types";

export type ScheduleStatus = "active" | "paused" | "completed";

export type { ScheduleCadence } from "@getpaseo/protocol/schedule/types";
import type { ScheduleCadence } from "@getpaseo/protocol/schedule/types";

export type ScheduleTarget = CreateScheduleInput["target"];

export interface ScheduleRunConfigSnapshot {
  name: string | null;
  prompt: string;
  cadence: ScheduleCadence;
  target: StoredScheduleTarget;
  maxRuns: number | null;
  expiresAt: string | null;
}

export interface ScheduleRunRecord {
  id: string;
  scheduledFor: string;
  startedAt: string;
  endedAt: string | null;
  status: "running" | "succeeded" | "failed";
  agentId: string | null;
  workspaceId?: string | null;
  output: string | null;
  error: string | null;
  configSnapshot?: ScheduleRunConfigSnapshot;
}

export interface ScheduleRecord {
  resultNotification?:
    | import("@getpaseo/protocol/schedule/result-notifications").ScheduleResultNotification
    | null;
  id: string;
  name: string | null;
  prompt: string;
  cadence: ScheduleCadence;
  target: StoredScheduleTarget;
  status: ScheduleStatus;
  createdAt: string;
  updatedAt: string;
  nextRunAt: string | null;
  lastRunAt: string | null;
  pausedAt: string | null;
  expiresAt: string | null;
  maxRuns: number | null;
  runs: ScheduleRunRecord[];
}

export interface ScheduleListItem {
  id: string;
  name: string | null;
  cadence: ScheduleCadence;
  target: StoredScheduleTarget;
  status: ScheduleStatus;
  nextRunAt: string | null;
  lastRunAt: string | null;
  createdAt: string;
  updatedAt: string;
  pausedAt: string | null;
  expiresAt: string | null;
  maxRuns: number | null;
}

export type CreateScheduleInput = Parameters<DaemonClient["scheduleCreate"]>[0];

export interface ScheduleCreatePayload {
  requestId: string;
  schedule: ScheduleListItem | null;
  error: string | null;
}

export interface ScheduleListPayload {
  requestId: string;
  schedules: ScheduleListItem[];
  error: string | null;
}

export interface ScheduleInspectPayload {
  requestId: string;
  schedule: ScheduleRecord | null;
  error: string | null;
}

export interface ScheduleLogsPayload {
  requestId: string;
  runs: ScheduleRunRecord[];
  error: string | null;
}

export interface SchedulePausePayload {
  requestId: string;
  schedule: ScheduleListItem | null;
  error: string | null;
}

export interface ScheduleResumePayload {
  requestId: string;
  schedule: ScheduleListItem | null;
  error: string | null;
}

export interface ScheduleDeletePayload {
  requestId: string;
  scheduleId: string;
  error: string | null;
}

export interface ScheduleRunOncePayload {
  requestId: string;
  schedule: ScheduleRecord | null;
  error: string | null;
}

export type UpdateScheduleNewAgentConfig = NonNullable<UpdateScheduleInput["newAgentConfig"]>;

export interface UpdateScheduleBashConfig {
  cwd?: string;
  shell?: string | null;
  timeoutMs?: number | null;
}

export type UpdateScheduleInput = Parameters<DaemonClient["scheduleUpdate"]>[0];

export interface ScheduleUpdatePayload {
  requestId: string;
  schedule: ScheduleRecord | null;
  error: string | null;
}

export interface ScheduleDaemonClient {
  scheduleCreate(input: CreateScheduleInput): Promise<ScheduleCreatePayload>;
  scheduleList(): Promise<ScheduleListPayload>;
  scheduleInspect(input: { id: string }): Promise<ScheduleInspectPayload>;
  scheduleLogs(input: { id: string }): Promise<ScheduleLogsPayload>;
  schedulePause(input: { id: string }): Promise<SchedulePausePayload>;
  scheduleResume(input: { id: string }): Promise<ScheduleResumePayload>;
  scheduleDelete(input: { id: string }): Promise<ScheduleDeletePayload>;
  scheduleRunOnce(input: { id: string }): Promise<ScheduleRunOncePayload>;
  scheduleUpdate(input: UpdateScheduleInput): Promise<ScheduleUpdatePayload>;
  close(): Promise<void>;
}
