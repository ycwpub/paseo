import { useCallback, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  LarkLaneBinding,
  LarkLaneDirectoryPolicy,
  LarkLanePolicy,
  LarkLanePolicyRecord,
} from "@getpaseo/protocol/messages";
import { larkLaneQueryKey } from "@/data/lark-channel";
import { useReplicaQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export interface LarkLaneSnapshot {
  policy: LarkLanePolicyRecord;
  bindings: LarkLaneBinding[];
}

export interface UseLarkLaneResult {
  snapshot: LarkLaneSnapshot | null;
  isLoading: boolean;
  isMutating: boolean;
  error: Error | null;
  setPolicy: (
    policy: LarkLanePolicy,
    directoryPolicy: LarkLaneDirectoryPolicy,
  ) => Promise<LarkLanePolicyRecord>;
}

export function useLarkLane(
  serverId: string,
  enabled: boolean,
  botId: string | null,
  chatId: string,
): UseLarkLaneResult {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => larkLaneQueryKey(serverId, botId ?? "", chatId),
    [serverId, botId, chatId],
  );
  const queryEnabled =
    enabled && connected && Boolean(client) && Boolean(botId) && chatId.trim().length > 0;
  const query = useReplicaQuery({
    queryKey,
    pushEvent: "channel.lark.lane.changed",
    enabled: queryEnabled,
    queryFn: async (): Promise<LarkLaneSnapshot> => {
      if (!client || !botId) throw new Error("Host is disconnected");
      const [policyResult, bindingsResult] = await Promise.all([
        client.getLarkLanePolicy({ botId, chatId }),
        client.listLarkLaneBindings({ botId, chatId }),
      ]);
      if (policyResult.error) throw new Error(policyResult.error);
      if (bindingsResult.error) throw new Error(bindingsResult.error);
      if (!policyResult.policy) throw new Error("Lark lane policy is unavailable");
      return { policy: policyResult.policy, bindings: bindingsResult.bindings };
    },
  });
  const mutation = useMutation({
    mutationFn: async (input: {
      policy: LarkLanePolicy;
      directoryPolicy: LarkLaneDirectoryPolicy;
    }) => {
      if (!client || !botId) throw new Error("Host is disconnected");
      const result = await client.setLarkLanePolicy({
        botId,
        chatId,
        policy: input.policy,
        directoryPolicy: input.directoryPolicy,
      });
      if (result.error || !result.policy) {
        throw new Error(result.error ?? "Lark lane policy was not updated");
      }
      return result.policy;
    },
    onSuccess: (policy) => {
      queryClient.setQueryData(queryKey, (previous: LarkLaneSnapshot | undefined) => ({
        policy,
        bindings: previous?.bindings ?? [],
      }));
    },
  });
  const setPolicy = useCallback(
    (policy: LarkLanePolicy, directoryPolicy: LarkLaneDirectoryPolicy) =>
      mutation.mutateAsync({ policy, directoryPolicy }),
    [mutation],
  );
  return {
    snapshot: query.data ?? null,
    isLoading: query.isLoading,
    isMutating: mutation.isPending,
    error: query.error ?? mutation.error,
    setPolicy,
  };
}
