import { useMemo } from "react";
import type { LarkHandoffRecord } from "@getpaseo/protocol/messages";
import { larkHandoffsQueryKey } from "@/data/lark-channel";
import { useReplicaQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export interface UseLarkHandoffsResult {
  handoffs: LarkHandoffRecord[];
  isLoading: boolean;
  error: Error | null;
}

export function useLarkHandoffs(serverId: string, enabled: boolean): UseLarkHandoffsResult {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryKey = useMemo(() => larkHandoffsQueryKey(serverId), [serverId]);
  const query = useReplicaQuery({
    queryKey,
    pushEvent: "channel.lark.handoff.changed",
    enabled: enabled && connected && Boolean(client),
    queryFn: async () => {
      if (!client) throw new Error("Host is disconnected");
      const result = await client.listLarkHandoffs();
      if (result.error) throw new Error(result.error);
      return result.handoffs;
    },
  });
  return {
    handoffs: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
  };
}
