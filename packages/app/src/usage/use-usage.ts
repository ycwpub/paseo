import { useCallback, useEffect, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import type { MonthlyBudget, UsageQuery } from "@getpaseo/protocol/usage/usage-messages";
import type { UsageBinding } from "./usage-binding";
import { useUsageAlertSubscription } from "./usage-notification-consumer";

export function useUsage(binding: UsageBinding, query: UsageQuery) {
  const cache = useQueryClient();
  const owner = useMemo(() => {
    let mounted = true;
    return {
      current: () => mounted && binding.isCurrent(),
      stop: () => {
        mounted = false;
      },
      start: () => {
        mounted = true;
      },
    };
  }, [binding]);
  const prefix = useMemo(() => ["usage-analytics", binding.key] as const, [binding.key]);
  const assertOwner = () => {
    if (!owner.current()) throw new Error("主机连接已变更");
  };
  const read = async <T>(fn: () => Promise<T>) => {
    assertOwner();
    const result = await fn();
    assertOwner();
    return result;
  };
  const report = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 15_000,
    queryKey: [...prefix, "report", query],
    queryFn: () => read(async () => (await binding.client.queryUsage(query)).report),
    retry: false,
  });
  const budget = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 15_000,
    queryKey: [...prefix, "budget"],
    queryFn: () => read(async () => (await binding.client.getUsageBudget()).budget),
    retry: false,
  });
  const alerts = useFetchQuery({
    dataShape: "value",
    staleTimeMs: 15_000,
    queryKey: [...prefix, "alerts"],
    queryFn: () => read(async () => (await binding.client.listUsageBudgetAlerts()).alerts),
    retry: false,
  });
  const mutation = useMutation({
    mutationFn: (config: MonthlyBudget | null) =>
      read(async () =>
        config
          ? (await binding.client.setUsageBudget(config)).budget
          : (await binding.client.clearUsageBudget()).budget,
      ),
    onSuccess: async (value) => {
      assertOwner();
      cache.setQueryData([...prefix, "budget"], value);
      await cache.invalidateQueries({ queryKey: [...prefix, "budget"] });
      assertOwner();
      await cache.invalidateQueries({ queryKey: [...prefix, "alerts"] });
      assertOwner();
    },
  });
  useEffect(() => {
    owner.start();
    return owner.stop;
  }, [owner]);
  const onAlertsChange = useCallback(() => {
    if (owner.current()) void cache.invalidateQueries({ queryKey: [...prefix, "alerts"] });
  }, [owner, cache, prefix]);
  useUsageAlertSubscription(binding, onAlertsChange);
  return {
    report,
    budget,
    alerts,
    mutation,
    isCurrent: owner.current,
    refresh: async () => {
      assertOwner();
      await Promise.all([report.refetch(), budget.refetch(), alerts.refetch()]);
      assertOwner();
    },
  };
}
