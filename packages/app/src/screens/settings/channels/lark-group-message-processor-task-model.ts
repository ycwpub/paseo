import type { LarkGroupMessageProcessorTask } from "@getpaseo/protocol/messages";

export function canPauseGroupProcessorTask(
  task: Pick<LarkGroupMessageProcessorTask, "status" | "processingType">,
): boolean {
  return task.status === "pending" || (task.status === "running" && task.processingType === "bash");
}
