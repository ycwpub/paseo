import { useCallback, useEffect, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  SecurityRequestHistoryKind,
  SecurityRequestHistoryRecord,
  SecurityRequestTypeSummary,
} from "@getpaseo/protocol/messages";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

interface UseSecurityRequestHistoryInput {
  serverId: string;
  scope: "global" | "project";
  projectId?: string;
  kind: SecurityRequestHistoryKind;
  enabled: boolean;
}

interface SecurityRequestHistoryPage {
  records: SecurityRequestHistoryRecord[];
  summaries: SecurityRequestTypeSummary[];
  nextCursor: string | null;
  retentionDays: number;
}

export function securityRequestHistoryQueryKey(input: UseSecurityRequestHistoryInput) {
  return [
    "security-request-history",
    input.serverId,
    input.scope,
    input.projectId ?? null,
    input.kind,
  ] as const;
}

export function useSecurityRequestHistory(input: UseSecurityRequestHistoryInput) {
  const { serverId, scope, projectId, kind, enabled } = input;
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => securityRequestHistoryQueryKey({ serverId, scope, projectId, kind, enabled }),
    [enabled, kind, projectId, scope, serverId],
  );
  const [extraPages, setExtraPages] = useState<SecurityRequestHistoryPage[]>([]);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState<string | null>(null);
  const query = useFetchQuery({
    queryKey,
    enabled: enabled && connected && Boolean(client),
    dataShape: "list",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const payload = await client.listSecurityRequestHistory({
        scope,
        ...(projectId ? { projectId } : {}),
        kind,
        limit: 50,
      });
      if (payload.error) throw new Error(payload.error);
      return payload;
    },
  });

  useEffect(() => {
    setExtraPages([]);
    setLoadMoreError(null);
  }, [query.data]);

  const deleteMutation = useMutation({
    mutationFn: async (recordIds: readonly string[]) => {
      if (!client) throw new Error("主机未连接");
      let deletedCount = 0;
      for (let offset = 0; offset < recordIds.length; offset += 500) {
        const payload = await client.deleteSecurityRequestHistory({
          scope,
          ...(projectId ? { projectId } : {}),
          kind,
          recordIds: recordIds.slice(offset, offset + 500),
        });
        if (payload.error) throw new Error(payload.error);
        deletedCount += payload.deletedCount;
      }
      return deletedCount;
    },
    onSuccess: async () => {
      setExtraPages([]);
      await queryClient.invalidateQueries({ queryKey });
    },
  });
  const records = useMemo(
    () => [...(query.data?.records ?? []), ...extraPages.flatMap((page) => page.records)],
    [extraPages, query.data?.records],
  );
  const summaries = query.data?.summaries ?? [];
  const retentionDays = query.data?.retentionDays ?? 30;
  const nextCursor = extraPages.at(-1)?.nextCursor ?? query.data?.nextCursor ?? null;
  const refresh = useCallback(async () => {
    setExtraPages([]);
    setLoadMoreError(null);
    await query.refetch();
  }, [query]);
  const loadMore = useCallback(async () => {
    if (!client || !nextCursor || isLoadingMore) return;
    setIsLoadingMore(true);
    setLoadMoreError(null);
    try {
      const payload = await client.listSecurityRequestHistory({
        scope,
        ...(projectId ? { projectId } : {}),
        kind,
        cursor: nextCursor,
        limit: 50,
      });
      if (payload.error) throw new Error(payload.error);
      setExtraPages((pages) => [...pages, payload]);
    } catch (error) {
      setLoadMoreError(error instanceof Error ? error.message : String(error));
    } finally {
      setIsLoadingMore(false);
    }
  }, [client, isLoadingMore, kind, nextCursor, projectId, scope]);
  const deleteRecords = useCallback(
    async (recordIds: readonly string[]) => await deleteMutation.mutateAsync(recordIds),
    [deleteMutation],
  );

  return {
    records,
    summaries,
    retentionDays,
    connected,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching,
    isLoadingMore,
    hasMore: nextCursor !== null,
    error: query.error?.message ?? deleteMutation.error?.message ?? loadMoreError ?? null,
    isDeleting: deleteMutation.isPending,
    refresh,
    loadMore,
    deleteRecords,
  };
}
