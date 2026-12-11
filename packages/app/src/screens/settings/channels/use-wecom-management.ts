import { useCallback } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import type { WecomManagementOperation } from "@getpaseo/protocol/messages";
import {
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
  useHostRuntimeSnapshot,
} from "@/runtime/host-runtime";

export function useWecomManagement(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const generation = useHostRuntimeSnapshot(serverId)?.clientGeneration;
  const queryClient = useQueryClient();
  const queryKey = ["wecom-management", serverId, generation] as const;
  const query = useFetchQuery({
    queryKey,
    dataShape: "value",
    staleTimeMs: 0,
    enabled: Boolean(client && connected),
    refetchInterval: 3000,
    queryFn: async () => {
      if (!client || !connected) throw new Error("主机已断开连接");
      const result = await client.manageWecomChannel({ action: "list" });
      if (result.error) throw new Error(result.error);
      return result;
    },
  });
  const mutation = useMutation({
    mutationFn: async (operation: WecomManagementOperation) => {
      if (!client || !connected) throw new Error("主机已断开连接");
      const result = await client.manageWecomChannel(operation);
      if (result.error) throw new Error(result.error);
      return result;
    },
    onSuccess: (result) => {
      queryClient.setQueryData(queryKey, result);
    },
  });
  const { refetch } = query;
  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);
  return {
    client,
    connected,
    data: query.data,
    loading: query.isLoading,
    error: query.error instanceof Error ? query.error.message : null,
    busy: mutation.isPending,
    perform: mutation.mutateAsync,
    refresh,
  };
}
