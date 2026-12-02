import { useEffect, useMemo, useRef } from "react";
import { larkChannelQueryKey } from "@/data/lark-channel";
import { useReplicaQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function useLarkChannelStatus(serverId: string, enabled = true) {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const queryKey = useMemo(() => larkChannelQueryKey(serverId), [serverId]);
  const queryEnabled = Boolean(enabled && client && isConnected);
  const lastRefreshKeyRef = useRef<string | null>(null);
  const query = useReplicaQuery({
    queryKey,
    pushEvent: "channel.lark.status_changed",
    enabled: queryEnabled,
    queryFn: async () => {
      if (!client) throw new Error("Host is disconnected");
      const result = await client.getLarkChannelStatus();
      if (result.error) throw new Error(result.error);
      if (!result.status) throw new Error("Lark channel status is unavailable");
      return result.status;
    },
  });
  const { refetch } = query;
  useEffect(() => {
    if (!queryEnabled) {
      lastRefreshKeyRef.current = null;
      return;
    }
    const refreshKey = `${serverId}:lark-channel`;
    if (lastRefreshKeyRef.current === refreshKey) return;
    lastRefreshKeyRef.current = refreshKey;
    void refetch();
  }, [queryEnabled, refetch, serverId]);
  return query;
}
