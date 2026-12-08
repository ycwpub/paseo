import type { BudgetAlert } from "@getpaseo/protocol/usage/usage-messages";
import type { DaemonClient } from "@getpaseo/client";
import type { sendOsNotification } from "@/utils/os-notifications";

interface AlertSubscription {
  key: string;
  serverId: string;
  client: Pick<
    DaemonClient,
    | "supportsUsageLiveAlerts"
    | "listUsageLiveBudgetAlerts"
    | "claimUsageLiveBudgetAlert"
    | "completeUsageBudgetAlert"
  >;
  isCurrent: () => boolean;
  present: typeof sendOsNotification;
  onChange?: () => void;
}
interface Source {
  client: AlertSubscription["client"];
  subscribers: Set<AlertSubscription>;
  stop: () => void;
}
const sources = new Map<string, Source>();

export function subscribeUsageAlerts(input: AlertSubscription): () => void {
  if (input.client.supportsUsageLiveAlerts?.() !== true) return () => {};
  // Each subscription is independent even when callers pass the same options object.
  const subscriber = { ...input };
  let source = sources.get(input.key);
  if (!source) {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const seen = new Set<string>();
    source = {
      client: input.client,
      subscribers: new Set(),
      stop: () => {
        stopped = true;
        if (timer) clearTimeout(timer);
      },
    };
    const captured = source;
    const current = () =>
      !stopped &&
      captured.client.supportsUsageLiveAlerts?.() === true &&
      [...captured.subscribers].some((value) => value.isCurrent());
    const remember = (id: string) => {
      seen.add(id);
      if (seen.size > 384) seen.delete(seen.values().next().value!);
    };
    const present = async (record: BudgetAlert) => {
      if (!current()) return;
      remember(record.id);
      // The server persists unknown before granting a single authenticated claimant permission.
      const { alert } = await captured.client.claimUsageLiveBudgetAlert(record.id);
      if (!current() || !alert) return;
      const outlet = [...captured.subscribers].find((value) => value.isCurrent());
      if (!outlet || !current()) return;
      let outcome: "presented" | "unknown" = "unknown";
      try {
        if (
          await outlet.present(
            {
              title: "Paseo 月度预算提醒",
              body: `${alert.period} UTC: 达到 ${alert.threshold}% 预算阈值；已知金额 $${alert.actualCostUsd}，包含估算，不是实际账单。`,
              data: { serverId: input.serverId, budgetAlertId: alert.id },
            },
            current,
          )
        )
          outcome = "presented";
      } catch {
        // Ambiguous presentation is not retried.
      }
      if (!current()) return;
      await captured.client.completeUsageBudgetAlert(alert.id, outcome);
      if (!current()) return;
      for (const value of captured.subscribers) if (value.isCurrent()) value.onChange?.();
    };
    const poll = async () => {
      try {
        if (!current()) return;
        const { alerts, live } = await captured.client.listUsageLiveBudgetAlerts();
        if (!current()) return;
        if (live !== true) return;
        for (const alert of alerts.slice(0, 384)) {
          if (!current()) return;
          if (alert.status !== "pending") {
            remember(alert.id);
            continue;
          }
          if (seen.has(alert.id)) continue;
          await present(alert).catch(() => {});
          if (!current()) return;
        }
      } catch {
        // A failed read does not establish a history baseline or grant permission.
      } finally {
        if (current())
          timer = setTimeout(() => {
            void poll();
          }, 15_000);
      }
    };
    captured.subscribers.add(subscriber);
    sources.set(input.key, captured);
    void poll();
  } else {
    if (source.client !== input.client)
      throw new Error("Usage notification source identity mismatch");
    source.subscribers.add(subscriber);
  }
  const captured = source;
  return () => {
    captured.subscribers.delete(subscriber);
    if (captured.subscribers.size === 0) {
      captured.stop();
      if (sources.get(input.key) === captured) sources.delete(input.key);
    }
  };
}
