import type { TFunction } from "i18next";
import type { LeaderTask, LeaderTaskStatus } from "@getpaseo/protocol/leader";
import type { ComposerTrackPillSegment } from "@/composer/tracks";

const TASK_STATUS_ORDER: Record<LeaderTaskStatus, number> = {
  waiting_input: 0,
  running: 1,
  failed: 2,
  completed: 3,
};

export function sortLeaderTasks(tasks: readonly LeaderTask[]): LeaderTask[] {
  return [...tasks].sort((left, right) => {
    const statusOrder = TASK_STATUS_ORDER[left.status] - TASK_STATUS_ORDER[right.status];
    if (statusOrder !== 0) return statusOrder;
    return right.updatedAt.localeCompare(left.updatedAt);
  });
}

export function latestLeaderInstruction(task: LeaderTask): string {
  for (let index = task.instructions.length - 1; index >= 0; index -= 1) {
    const instruction = task.instructions[index]?.trim();
    if (instruction) return instruction;
  }
  return "";
}

export function deriveLeaderTaskStatus(
  task: LeaderTask,
  pendingPermissionCount: number,
  childStatus?: string | null,
): LeaderTaskStatus {
  if (task.status === "completed" || task.status === "failed") return task.status;
  if (pendingPermissionCount > 0) return "waiting_input";
  if (childStatus === "error") return "failed";
  return task.status;
}

export function buildLeaderTasksPillPresentation(
  t: TFunction,
  tasks: readonly LeaderTask[],
): {
  segments: ComposerTrackPillSegment[];
  accessibilityLabel: string;
} {
  const counts: Record<LeaderTaskStatus, number> = {
    running: 0,
    waiting_input: 0,
    completed: 0,
    failed: 0,
  };
  for (const task of tasks) counts[task.status] += 1;

  const segments: ComposerTrackPillSegment[] = [];
  if (counts.running > 0) {
    segments.push({ bucket: "running", text: t("leader.pillRunning", { count: counts.running }) });
  }
  if (counts.waiting_input > 0) {
    segments.push({
      bucket: "needs_input",
      text: t("leader.pillWaitingInput", { count: counts.waiting_input }),
    });
  }
  if (counts.failed > 0) {
    segments.push({ bucket: "failed", text: t("leader.pillFailed", { count: counts.failed }) });
  }
  if (segments.length === 0) {
    segments.push({ bucket: null, text: t("leader.pillTotal", { count: tasks.length }) });
  }
  return {
    segments,
    accessibilityLabel: segments.map((segment) => segment.text).join(", "),
  };
}
