import { useCallback, useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { getToolCatalogStatus, toolCatalogQueryKey } from "./tool-catalog-model";

export function useToolCatalog(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "cliToolCatalog");
  const connected = isConnected && Boolean(client);
  const enabled = connected && supported;
  const queryKey = useMemo(() => toolCatalogQueryKey(serverId), [serverId]);
  const query = useFetchQuery({
    queryKey,
    enabled,
    // A catalog is one Host-owned value; list placeholders retain another Host's data.
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("Host is offline");
      const payload = await client.listCliTools();
      if (payload.error) throw new Error(payload.error);
      return payload;
    },
  });
  const { refetch } = query;
  const refresh = useCallback(async () => {
    if (enabled) await refetch();
  }, [enabled, refetch]);
  const error = query.error?.message ?? null;
  const status = getToolCatalogStatus({
    connected,
    supported,
    isLoading: query.isLoading,
    error,
    hasData: query.data !== undefined,
  });

  return {
    status,
    tools: enabled ? (query.data?.tools ?? []) : [],
    configPath: enabled ? (query.data?.configPath ?? null) : null,
    configError: enabled ? (query.data?.configError ?? null) : null,
    error,
    isRefreshing: query.isFetching,
    refresh,
  };
}
