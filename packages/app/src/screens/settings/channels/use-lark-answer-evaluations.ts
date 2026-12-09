import { useMemo } from "react";
import type { LarkAnswerEvaluationRecord } from "@getpaseo/protocol/messages";
import { larkAnswerEvaluationsQueryKey } from "@/data/lark-channel";
import { useReplicaQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export interface UseLarkAnswerEvaluationsResult {
  evaluations: LarkAnswerEvaluationRecord[];
  isLoading: boolean;
  error: Error | null;
}

export function useLarkAnswerEvaluations(
  serverId: string,
  enabled: boolean,
): UseLarkAnswerEvaluationsResult {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryKey = useMemo(() => larkAnswerEvaluationsQueryKey(serverId), [serverId]);
  const query = useReplicaQuery({
    queryKey,
    pushEvent: "channel.lark.evaluation.changed",
    // The host currently has no evaluation push publisher. Refresh while this view is observed.
    refetchInterval: 15_000,
    enabled: enabled && connected && Boolean(client),
    queryFn: async () => {
      if (!client) throw new Error("Host is disconnected");
      const result = await client.listLarkAnswerEvaluations();
      if (result.error) throw new Error(result.error);
      return result.evaluations;
    },
  });
  return {
    evaluations: query.data ?? [],
    isLoading: query.isLoading,
    error: query.error,
  };
}
