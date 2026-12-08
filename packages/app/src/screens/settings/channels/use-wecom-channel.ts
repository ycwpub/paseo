import { useCallback, useMemo } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { WecomChannelConfig } from "@getpaseo/protocol/messages";
import type { SetWecomConfigOptions } from "@getpaseo/client";
import { wecomChannelQueryKey } from "@/data/lark-channel";
import { useReplicaQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export interface UseWecomChannelResult {
  config: WecomChannelConfig | null;
  isLoading: boolean;
  isConnected: boolean;
  error: Error | null;
  mutationError: Error | null;
  isMutating: boolean;
  configure: (input: SetWecomConfigOptions) => Promise<WecomChannelConfig>;
  setEnabled: (enabled: boolean) => Promise<WecomChannelConfig>;
}

export function useWecomChannel(serverId: string, enabled: boolean): UseWecomChannelResult {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const queryClient = useQueryClient();
  const queryKey = useMemo(() => wecomChannelQueryKey(serverId), [serverId]);

  const query = useReplicaQuery({
    queryKey,
    pushEvent: "channel.wecom.config_changed",
    enabled: enabled && isConnected && Boolean(client),
    queryFn: async () => {
      if (!client) {
        throw new Error("Host is disconnected");
      }
      const result = await client.getWecomConfig();
      if (result.error) {
        throw new Error(result.error);
      }
      return result.config;
    },
  });

  const mutation = useMutation({
    mutationFn: async (operation: () => Promise<WecomChannelConfig>) => operation(),
    onSuccess: (config) => {
      queryClient.setQueryData(queryKey, config);
    },
  });

  const run = useCallback(
    async (
      operation: () => Promise<{ config: WecomChannelConfig | null; error: string | null }>,
    ) => {
      return mutation.mutateAsync(async () => {
        const result = await operation();
        if (result.error) {
          throw new Error(result.error);
        }
        return result.config ?? { botId: "", enabled: false, hasSecret: false };
      });
    },
    [mutation],
  );

  const configure = useCallback(
    (input: SetWecomConfigOptions) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.setWecomConfig(input));
    },
    [client, run],
  );

  const setEnabled = useCallback(
    (value: boolean) => {
      if (!client) {
        return Promise.reject(new Error("Host is disconnected"));
      }
      return run(() => client.setWecomConfig({ enabled: value }));
    },
    [client, run],
  );

  return {
    config: query.data ?? null,
    isLoading: query.isLoading && !query.error,
    isConnected,
    error: query.error,
    mutationError: mutation.error,
    isMutating: mutation.isPending,
    configure,
    setEnabled,
  };
}
