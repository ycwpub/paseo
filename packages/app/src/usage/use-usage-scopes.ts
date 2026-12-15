import { useEffect, useMemo } from "react";
import type { UsageScopeQuery } from "@getpaseo/protocol/usage/usage-scope-messages";
import { useFetchQuery } from "@/data/query";
import type { UsageBinding } from "./usage-binding";

export function useUsageScopes(binding: UsageBinding, query: UsageScopeQuery) {
  const owner = useMemo(() => ({ mounted: true, binding }), [binding]);
  useEffect(() => {
    owner.mounted = true;
    return () => {
      owner.mounted = false;
    };
  }, [owner]);
  return useFetchQuery({
    dataShape: "value",
    staleTimeMs: 15_000,
    retry: false,
    queryKey: ["usage-scopes", binding.key, query],
    queryFn: async () => {
      const current = () => owner.mounted && owner.binding.isCurrent();
      if (!current()) throw new Error("主机连接已变更");
      const result = await binding.client.queryUsageScopes(query);
      if (!current()) throw new Error("主机连接已变更");
      return result.report;
    },
  });
}
