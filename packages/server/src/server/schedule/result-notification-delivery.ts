import type {
  ScheduleNotificationDestination,
  ScheduleNotificationReceipt,
  ScheduleResultNotification,
} from "@getpaseo/protocol/schedule/result-notifications";
import type { ScheduleStore } from "./store.js";
import { evaluateScheduleNotification } from "./result-notification-rules.js";

export type ScheduleNotificationSender = (input: {
  destination: ScheduleNotificationDestination;
  text: string;
  requestId: string;
  scheduleId?: string;
  runId?: string;
  agentId?: string | null;
  /** Frozen per-run notification snapshot, including bot card policy. */
  notification?: ScheduleResultNotification;
}) => Promise<{ messageId: string | null }>;

export class ScheduleNotificationUnknownError extends Error {}

export async function deliverScheduleResultNotification(
  store: ScheduleStore,
  scheduleId: string,
  runId: string,
  sender: ScheduleNotificationSender | undefined,
  now: () => Date,
): Promise<void> {
  let claimed = false;
  const schedule = await store.update(scheduleId, (current) => ({
    ...current,
    runs: current.runs.map((run) => {
      const config = run.configSnapshot?.resultNotification;
      if (run.id !== runId || run.status === "running" || run.notification || !config) return run;
      claimed = true;
      return {
        ...run,
        notification: {
          status: "sending" as const,
          destination: config.destination,
          text: "",
          reason: null,
          attemptedAt: now().toISOString(),
          completedAt: null,
          messageId: null,
        },
      };
    }),
  }));
  if (!claimed || !schedule) return;
  const run = schedule.runs.find((entry) => entry.id === runId)!;
  const config = run.configSnapshot!.resultNotification!;
  let receipt = run.notification!;
  const save = async (patch: Partial<ScheduleNotificationReceipt>): Promise<boolean> => {
    receipt = { ...receipt, ...patch };
    let saved = false;
    await store.update(scheduleId, (current) => ({
      ...current,
      runs: current.runs.map((entry) => {
        if (entry.id !== runId) return entry;
        saved = true;
        return { ...entry, notification: receipt };
      }),
    }));
    return saved;
  };
  try {
    const result = run.finalOutput ?? (run.status === "failed" ? run.error : null) ?? "";
    const evaluation = await evaluateScheduleNotification(config, {
      taskName: run.configSnapshot!.name ?? scheduleId,
      result,
      status: run.status as "succeeded" | "failed",
      error: run.error ?? "",
    });
    if (!evaluation.shouldNotify) {
      await save({
        status: "skipped",
        text: evaluation.text,
        reason: evaluation.reason,
        completedAt: now().toISOString(),
      });
      return;
    }
    if (!sender) throw new Error("结果通知发送接口不可用");
    if (!(await save({ text: evaluation.text }))) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const sent = await Promise.race([
        sender({
          destination: config.destination,
          text: evaluation.text,
          requestId: runId,
          scheduleId,
          runId,
          agentId: run.agentId ?? null,
          notification: config,
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(new ScheduleNotificationUnknownError("通知发送超时，结果未知；不会自动重发")),
            30_000,
          );
        }),
      ]);
      await save({ status: "sent", messageId: sent.messageId, completedAt: now().toISOString() });
    } finally {
      clearTimeout(timer);
    }
  } catch (error) {
    await save({
      status: error instanceof ScheduleNotificationUnknownError ? "unknown" : "failed",
      reason: error instanceof Error ? error.message : String(error),
      completedAt: now().toISOString(),
    });
  }
}

export async function recoverScheduleResultNotifications(
  store: ScheduleStore,
  now: () => Date,
): Promise<void> {
  for (const schedule of await store.list()) {
    if (!schedule.runs.some((run) => run.notification?.status === "sending")) continue;
    await store.update(schedule.id, (current) => ({
      ...current,
      runs: current.runs.map((run) =>
        run.notification?.status === "sending"
          ? {
              ...run,
              notification: {
                ...run.notification,
                status: "unknown" as const,
                completedAt: now().toISOString(),
                reason: "Daemon 重启时通知仍在发送，结果未知；不会自动重发",
              },
            }
          : run,
      ),
    }));
  }
}
