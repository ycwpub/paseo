import { useCallback, useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { cliLoginProfilesQueryKey } from "./cli-login-profiles-model";

export function useCliLoginProfiles(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const connected = isConnected && Boolean(client);
  const queryKey = useMemo(() => cliLoginProfilesQueryKey(serverId), [serverId]);
  const query = useFetchQuery({
    queryKey,
    enabled: connected,
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("Host is offline");
      const payload = await client.listCliLoginProfiles();
      if (payload.error) throw new Error(payload.error);
      return payload;
    },
  });
  const { refetch } = query;
  const refresh = useCallback(async () => {
    if (connected) await refetch();
  }, [connected, refetch]);

  return {
    connected,
    profiles: connected ? (query.data?.profiles ?? []) : [],
    configPath: connected ? (query.data?.configPath ?? null) : null,
    configError: connected ? (query.data?.configError ?? null) : null,
    error: query.error?.message ?? null,
    isLoading: query.isLoading,
    isRefreshing: query.isFetching,
    refresh,
  };
}
