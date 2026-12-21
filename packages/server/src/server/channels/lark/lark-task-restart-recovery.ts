import type {
  LarkGroupMessageProcessorTask,
  LarkSubstituteTask,
} from "@getpaseo/protocol/messages";

export const LARK_DAEMON_RESTART_INTERRUPTED_ERROR = "Paseo daemon 重启前任务未完成";

export interface LarkTaskRecoveryWindow {
  upgraded: boolean;
  startedAt: number;
  endedAt: number;
}

export interface LarkTaskFailureShape {
  status: string;
  failureStage?: string | null;
  error?: string | null;
  completedAt?: string | null;
  updatedAt?: string | null;
}

export function isLarkRestartInterruptedTask(task: LarkTaskFailureShape): boolean {
  return (
    task.status === "failed" &&
    task.failureStage === "processing" &&
    task.error === LARK_DAEMON_RESTART_INTERRUPTED_ERROR
  );
}

const AGGREGATOR_TRANSIENT_ERROR =
  /ECONNREFUSED|ECONNRESET|ETIMEDOUT|fetch failed|socket hang up|aggregator_conversion_unavailable|模型聚合代理/iu;

/**
 * A task that failed inside the aggregator upgrade window with a transient
 * connectivity error was interrupted by the upgrade rather than by its own work.
 */
export function failedDuringAggregatorUpgrade(
  task: LarkTaskFailureShape,
  window: LarkTaskRecoveryWindow | undefined,
): boolean {
  if (!window?.upgraded) return false;
  const raw = task.completedAt ?? task.updatedAt;
  const failedAt = raw ? Date.parse(raw) : NaN;
  if (!Number.isFinite(failedAt) || failedAt < window.startedAt || failedAt > window.endedAt) {
    return false;
  }
  return Boolean(task.error && AGGREGATOR_TRANSIENT_ERROR.test(task.error));
}

export interface RestartInterruptedTaskStores {
  substituteTasks: {
    list(): LarkSubstituteTask[];
    resetFailedForRetry(taskIds: readonly string[], now: string): Promise<string[]>;
  };
  groupTasks: {
    list(): LarkGroupMessageProcessorTask[];
    resetFailedForRetry(taskIds: readonly string[], now: string): Promise<string[]>;
  };
}

export interface ResetRestartInterruptedTasksInput {
  stores: RestartInterruptedTaskStores;
  getSubstituteMode(modeId: string): { enabled?: boolean } | null | undefined;
  getGroupProcessor(processorId: string): { enabled?: boolean } | null | undefined;
  isBotEnabled(botId: string): boolean;
  aggregatorUpgrade?: LarkTaskRecoveryWindow;
  now: string;
}

/**
 * Daemon restart step 3: reset Lark tasks that failed because the daemon
 * restarted or the model aggregator was upgraded, so they can be retried.
 */
export async function resetRestartInterruptedLarkTasks(
  input: ResetRestartInterruptedTasksInput,
): Promise<{ substituteTasks: LarkSubstituteTask[]; groupTasks: LarkGroupMessageProcessorTask[] }> {
  const recoverable = (task: LarkTaskFailureShape) =>
    isLarkRestartInterruptedTask(task) ||
    failedDuringAggregatorUpgrade(task, input.aggregatorUpgrade);

  const substituteById = new Map(
    input.stores.substituteTasks
      .list()
      .filter(
        (task) =>
          recoverable(task) &&
          input.getSubstituteMode(task.modeId)?.enabled === true &&
          (Boolean(task.identity) || input.isBotEnabled(task.botId)),
      )
      .map((task) => [task.id, task]),
  );
  const substituteIds = await input.stores.substituteTasks.resetFailedForRetry(
    [...substituteById.keys()],
    input.now,
  );

  const groupById = new Map(
    input.stores.groupTasks
      .list()
      .filter(
        (task) => recoverable(task) && input.getGroupProcessor(task.processorId)?.enabled === true,
      )
      .map((task) => [task.id, task]),
  );
  const groupIds = await input.stores.groupTasks.resetFailedForRetry(
    [...groupById.keys()],
    input.now,
  );

  return {
    substituteTasks: substituteIds
      .map((id) => substituteById.get(id))
      .filter((task): task is LarkSubstituteTask => Boolean(task)),
    groupTasks: groupIds
      .map((id) => groupById.get(id))
      .filter((task): task is LarkGroupMessageProcessorTask => Boolean(task)),
  };
}
