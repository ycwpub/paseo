import {
  scheduleNotificationTargets,
  type ScheduleNotificationDestination,
  type ScheduleNotificationReceipt,
  type ScheduleNotificationTargetReceipt,
  type ScheduleResultNotification,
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

const TARGET_TIMEOUT_MS = 30_000;
const RECOVERED_REASON = "Daemon 重启时通知仍在发送，结果未知；不会自动重发";

function summarizeTargetReceipts(
  targets: ScheduleNotificationTargetReceipt[],
): Pick<ScheduleNotificationReceipt, "status" | "reason" | "messageId"> {
  let status: ScheduleNotificationReceipt["status"] = "sent";
  if (targets.some((target) => target.status === "sending")) status = "sending";
  else if (targets.some((target) => target.status === "unknown")) status = "unknown";
  else if (targets.some((target) => target.status === "failed")) status = "failed";
  else if (targets.some((target) => target.status === "skipped")) status = "skipped";
  const reasons = [
    ...new Set(
      targets.flatMap((target) =>
        target.reason
          ? [
              targets.length > 1
                ? `${target.destination.label || target.destination.chatId}：${target.reason}`
                : target.reason,
            ]
          : [],
      ),
    ),
  ];
  return {
    status,
    reason: reasons.length > 0 ? reasons.join("；") : null,
    messageId: targets.find((target) => target.messageId)?.messageId ?? null,
  };
}

function initialTargetReceipts(
  destinations: ScheduleNotificationDestination[],
): ScheduleNotificationTargetReceipt[] {
  return destinations.map((destination) => ({
    destination,
    status: "sending",
    reason: null,
    messageId: null,
  }));
}

function markSendingTargets(
  targets: ScheduleNotificationTargetReceipt[],
  status: "failed" | "unknown",
  reason: string,
): ScheduleNotificationTargetReceipt[] {
  const next: ScheduleNotificationTargetReceipt[] = [];
  for (const target of targets) {
    next.push(
      target.status === "sending" ? { ...target, status, reason, messageId: null } : target,
    );
  }
  return next;
}

async function sendTargetWithTimeout(
  sender: ScheduleNotificationSender,
  input: Parameters<ScheduleNotificationSender>[0],
): Promise<{ messageId: string | null }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      sender(input),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new ScheduleNotificationUnknownError("通知发送超时，结果未知；不会自动重发")),
          TARGET_TIMEOUT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

// oxlint-disable-next-line complexity -- Claims the run, evaluates the rule, and sends each target with independent timeout and receipt.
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
      const targets = scheduleNotificationTargets(config);
      return {
        ...run,
        notification: {
          status: "sending" as const,
          destination: targets[0]!,
          targets: initialTargetReceipts(targets),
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
  const targets = scheduleNotificationTargets(config);
  let receipt = run.notification!;
  let targetReceipts = receipt.targets
    ? receipt.targets.map((target) => ({ ...target }))
    : initialTargetReceipts(targets);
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
        targets: targetReceipts.map((target) => ({
          ...target,
          status: "skipped" as const,
          reason: evaluation.reason,
          messageId: null,
        })),
      });
      return;
    }
    if (!sender) throw new Error("结果通知发送接口不可用");
    if (!(await save({ text: evaluation.text }))) return;
    for (let index = 0; index < targets.length; index++) {
      const destination = targets[index]!;
      let sent: { messageId: string | null } | null = null;
      let error: unknown;
      try {
        sent = await sendTargetWithTimeout(sender, {
          destination,
          text: evaluation.text,
          requestId: targets.length === 1 ? runId : `${runId}:${index + 1}`,
          scheduleId,
          runId,
          agentId: run.agentId ?? null,
          notification: config,
        });
      } catch (caught) {
        error = caught;
      }
      targetReceipts[index] = sent
        ? { ...targetReceipts[index]!, status: "sent", reason: null, messageId: sent.messageId }
        : {
            ...targetReceipts[index]!,
            status: error instanceof ScheduleNotificationUnknownError ? "unknown" : "failed",
            reason: error instanceof Error ? error.message : String(error),
            messageId: null,
          };
      const completed = index === targets.length - 1;
      targetReceipts = targetReceipts.map((target) => ({ ...target }));
      const saved = await save({
        ...summarizeTargetReceipts(targetReceipts),
        ...(completed ? { completedAt: now().toISOString() } : {}),
        targets: targetReceipts,
      });
      if (!saved) return;
    }
  } catch (error) {
    const status = error instanceof ScheduleNotificationUnknownError ? "unknown" : "failed";
    const reason = error instanceof Error ? error.message : String(error);
    const failedTargets = markSendingTargets(targetReceipts, status, reason);
    await save({
      ...summarizeTargetReceipts(failedTargets),
      targets: failedTargets,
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
                reason: RECOVERED_REASON,
                ...(run.notification.targets
                  ? {
                      targets: run.notification.targets.map((target) =>
                        target.status === "sending"
                          ? {
                              ...target,
                              status: "unknown" as const,
                              reason: RECOVERED_REASON,
                              messageId: null,
                            }
                          : target,
                      ),
                    }
                  : {}),
              },
            }
          : run,
      ),
    }));
  }
}
