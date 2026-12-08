import { useCallback, useEffect, useMemo, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { LarkVoiceSummaryRecord } from "@getpaseo/protocol/channel/lark/voice-summary-rpc-schemas";
import { useReplicaQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function larkVoiceSummariesQueryKey(serverId: string) {
  return ["lark-voice-summaries", serverId] as const;
}

export function useLarkVoiceSummaries(serverId: string) {
  const supported = useHostFeature(serverId, "larkVoiceSummaries");
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId) && Boolean(client);
  const enabled = supported && connected;
  const queryClient = useQueryClient();
  const key = useMemo(() => larkVoiceSummariesQueryKey(serverId), [serverId]);
  const owner = useMemo(
    () => ({ active: false, client, enabled, serverId }),
    [client, enabled, serverId],
  );
  const pending = useRef(false);
  const query = useReplicaQuery({
    queryKey: key,
    pushEvent: "channel.lark.voice_summary.changed",
    enabled,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("disconnected");
      const result = await client.listLarkVoiceSummaries({ signal });
      if (result.error) throw new Error(result.error);
      return result.jobs;
    },
  });
  useEffect(() => {
    if (!client || !enabled) return;
    owner.active = true;
    void queryClient.invalidateQueries({ queryKey: key });
    const unsubscribe = client.on("channel.lark.voice_summary.changed", () => {
      if (owner.active) void queryClient.invalidateQueries({ queryKey: key });
    });
    return () => {
      owner.active = false;
      unsubscribe();
      void queryClient.cancelQueries({ queryKey: key });
    };
  }, [client, enabled, key, owner, queryClient]);
  const mutation = useMutation({
    mutationFn: async (request: {
      owner: typeof owner;
      operation: () => Promise<LarkVoiceSummaryRecord>;
    }) => request.operation(),
    onSuccess: (job, request) => {
      if (!request.owner.active || request.owner !== owner) return;
      queryClient.setQueryData<LarkVoiceSummaryRecord[]>(key, (previous) => {
        const jobs = previous ?? [];
        const current = jobs.find((entry) => entry.actionId === job.actionId);
        if (current && current.updatedAt > job.updatedAt) return jobs;
        return [job, ...jobs.filter((entry) => entry.actionId !== job.actionId)].slice(0, 100);
      });
    },
  });
  const operate = useCallback(
    async (actionId: string, cancel: boolean) => {
      if (!supported) throw new Error("capability_unavailable");
      if (!client || !enabled || !owner.active) throw new Error("disconnected");
      if (pending.current) throw new Error("operation_pending");
      pending.current = true;
      try {
        return await mutation.mutateAsync({
          owner,
          operation: async () => {
            const result = cancel
              ? await client.cancelLarkVoiceSummary(actionId)
              : await client.getLarkVoiceSummary(actionId);
            if (result.error || !result.job)
              throw new Error(result.error ?? "not_found_or_forbidden");
            return result.job;
          },
        });
      } finally {
        pending.current = false;
      }
    },
    [client, enabled, mutation, owner, supported],
  );
  return {
    supported,
    connected,
    jobs: query.data ?? [],
    isLoading: query.isLoading,
    isMutating: mutation.isPending,
    error:
      (owner.active && mutation.variables?.owner === owner ? mutation.error : null) ?? query.error,
    refresh: (actionId: string) => operate(actionId, false),
    cancel: (actionId: string) => operate(actionId, true),
  };
}
