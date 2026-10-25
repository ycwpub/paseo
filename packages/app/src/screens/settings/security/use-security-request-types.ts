import { useCallback, useMemo } from "react";
import type { SecurityRequestHistoryKind } from "@getpaseo/protocol/messages";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { collectSecurityRequestTypeSummaries } from "./security-request-type-export";

interface UseSecurityRequestTypesInput {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind?: SecurityRequestHistoryKind;
  query?: string;
  enabled: boolean;
}

export function useSecurityRequestTypes(input: UseSecurityRequestTypesInput) {
  const kind = input.kind ?? "tool_audit";
  const client = useHostRuntimeClient(input.serverId);
  const connected = useHostRuntimeIsConnected(input.serverId);
  const queryKey = useMemo(
    () =>
      [
        "security-request-types-all",
        input.serverId,
        input.scope,
        input.projectId ?? null,
        kind,
        input.query ?? null,
      ] as const,
    [input.projectId, input.query, input.scope, input.serverId, kind],
  );
  const query = useFetchQuery({
    queryKey,
    enabled: input.enabled && connected && Boolean(client),
    dataShape: "list",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      return await collectSecurityRequestTypeSummaries(async (cursor) => {
        return await client.listSecurityRequestHistory({
          scope: input.scope,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          kind,
          view: "types",
          ...(input.query ? { query: input.query } : {}),
          ...(cursor ? { cursor } : {}),
          limit: 200,
        });
      });
    },
  });
  const refresh = useCallback(async () => {
    await query.refetch();
  }, [query]);
  return {
    summaries: query.data?.summaries ?? [],
    retentionDays: query.data?.retentionDays ?? 30,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching,
    error: query.error?.message ?? null,
    refresh,
  };
}
