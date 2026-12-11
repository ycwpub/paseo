import { useCallback } from "react";
import { useQueryClient, useMutation } from "@tanstack/react-query";
import { useFetchQuery } from "@/data/query";
import type {
  LarkUserIdentityAction,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function useLarkUserIdentity(serverId: string, supported: boolean) {
  const client = useHostRuntimeClient(serverId),
    connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const key = ["lark-user-identity", serverId];
  const request = useCallback(
    async (action: LarkUserIdentityAction) => {
      if (!client || !connected) throw new Error("主机未连接");
      const result = await client.manageLarkUserIdentity(action);
      if (result.error) throw new Error(result.error);
      return result;
    },
    [client, connected],
  );
  const query = useFetchQuery({
    queryKey: key,
    dataShape: "value",
    staleTimeMs: 5000,
    enabled: supported && connected && !!client,
    queryFn: () => request({ op: "list" }),
    refetchInterval: 5000,
  });
  const mutation = useMutation({
    mutationFn: request,
    onSuccess: (result: LarkUserIdentityResponse) => queryClient.setQueryData(key, result),
  });
  return {
    accounts: query.data?.accounts ?? [],
    modes: query.data?.modes ?? [],
    loading: query.isLoading,
    busy: mutation.isPending,
    connected,
    error: query.error ?? mutation.error,
    act: mutation.mutateAsync,
    request,
  };
}
