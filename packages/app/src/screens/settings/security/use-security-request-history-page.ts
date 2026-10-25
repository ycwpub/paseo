import { useCallback, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  securityRequestHistoryPageQueryKey,
  type SecurityRequestHistoryPageQuery,
} from "./security-request-history-model";

interface UseSecurityRequestHistoryPageInput extends SecurityRequestHistoryPageQuery {
  enabled: boolean;
}

export function useSecurityRequestHistoryPage(input: UseSecurityRequestHistoryPageInput) {
  const client = useHostRuntimeClient(input.serverId);
  const connected = useHostRuntimeIsConnected(input.serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => securityRequestHistoryPageQueryKey(input), [input]);
  const query = useFetchQuery({
    queryKey,
    enabled: input.enabled && connected && Boolean(client),
    dataShape: "list",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const payload = await client.listSecurityRequestHistory({
        scope: input.scope,
        ...(input.projectId ? { projectId: input.projectId } : {}),
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        kind: input.kind,
        view: input.view,
        ...(input.query ? { query: input.query } : {}),
        ...(input.fromTimestamp ? { fromTimestamp: input.fromTimestamp } : {}),
        ...(input.toTimestamp ? { toTimestamp: input.toTimestamp } : {}),
        ...(input.cursor ? { cursor: input.cursor } : {}),
        limit: input.limit,
        ...(input.includeHttpRequestContent ? { includeHttpRequestContent: true } : {}),
      });
      if (payload.error) throw new Error(payload.error);
      return payload;
    },
  });
  const deleteMutation = useMutation({
    mutationFn: async (recordIds: readonly string[]) => {
      if (!client) throw new Error("主机未连接");
      let deletedCount = 0;
      for (let offset = 0; offset < recordIds.length; offset += 500) {
        const payload = await client.deleteSecurityRequestHistory({
          scope: input.scope,
          ...(input.projectId ? { projectId: input.projectId } : {}),
          kind: input.kind,
          recordIds: recordIds.slice(offset, offset + 500),
        });
        if (payload.error) throw new Error(payload.error);
        deletedCount += payload.deletedCount;
      }
      return deletedCount;
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["security-request-history-page", input.serverId, input.scope],
      });
    },
  });
  const refresh = useCallback(async () => {
    await query.refetch();
  }, [query]);
  const deleteRecords = useCallback(
    async (recordIds: readonly string[]) => await deleteMutation.mutateAsync(recordIds),
    [deleteMutation],
  );

  return {
    records: query.data?.records ?? [],
    summaries: query.data?.summaries ?? [],
    nextCursor: query.data?.nextCursor ?? null,
    retentionDays: query.data?.retentionDays ?? 30,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching,
    isDeleting: deleteMutation.isPending,
    error: query.error?.message ?? deleteMutation.error?.message ?? null,
    refresh,
    deleteRecords,
  };
}
