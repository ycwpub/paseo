import type { JsonValue } from "./agent-types.js";
import { LEADER_MODE_LABEL } from "./agent-labels.js";

export { LEADER_MODE_LABEL };
export const LEADER_TASKS_METADATA_KEY = "paseo.leader.tasks";
export const LEADER_PROMPT_INJECTED_METADATA_KEY = "paseo.leader.promptInjected";

export type LeaderTaskStatus = "running" | "waiting_input" | "completed" | "failed";

export interface LeaderTask {
  id: string;
  agentId: string;
  instructions: string[];
  status: LeaderTaskStatus;
  result?: string;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}

export const LEADER_TASK_LIMITS = {
  maxInstructionsPerTask: 12,
  maxInstructionChars: 4000,
  maxResultChars: 2000,
  maxCompletedTasks: 20,
} as const;

const LEADER_TASK_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "waiting_input",
  "completed",
  "failed",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readOptionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function parseLeaderTask(value: unknown): LeaderTask | null {
  if (!isRecord(value)) return null;
  if (
    typeof value.id !== "string" ||
    typeof value.agentId !== "string" ||
    !Array.isArray(value.instructions) ||
    !value.instructions.every((instruction) => typeof instruction === "string") ||
    typeof value.status !== "string" ||
    !LEADER_TASK_STATUSES.has(value.status) ||
    typeof value.createdAt !== "string" ||
    typeof value.updatedAt !== "string"
  ) {
    return null;
  }
  const result = readOptionalString(value.result);
  const error = readOptionalString(value.error);
  const completedAt = readOptionalString(value.completedAt);
  return {
    id: value.id,
    agentId: value.agentId,
    instructions: value.instructions as string[],
    status: value.status as LeaderTaskStatus,
    ...(result ? { result } : {}),
    ...(error ? { error } : {}),
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(completedAt ? { completedAt } : {}),
  };
}

export function parseLeaderTasks(value: JsonValue | undefined): LeaderTask[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    const parsed = parseLeaderTask(entry);
    return parsed ? [parsed] : [];
  });
}

export function toLeaderTasksMetadataValue(tasks: LeaderTask[]): JsonValue {
  return tasks as unknown as JsonValue;
}

export function truncateLeaderText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n[truncated ${text.length - maxChars} chars]`;
}

export function trimLeaderTasks(tasks: LeaderTask[]): LeaderTask[] {
  const active = tasks.filter(
    (task) => task.status === "running" || task.status === "waiting_input",
  );
  const finished = tasks
    .filter((task) => task.status === "completed" || task.status === "failed")
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
    .slice(0, LEADER_TASK_LIMITS.maxCompletedTasks);
  const keep = new Set([...active, ...finished].map((task) => task.id));
  return tasks.filter((task) => keep.has(task.id));
}
