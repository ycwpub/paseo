import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient, type QueryKey } from "@tanstack/react-query";
import type {
  LarkCommandConfig,
  LarkCommandConfigCreateInput,
  LarkCommandConfigUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import { useReplicaQuery, useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { larkCommandErrorMessage } from "./lark-command-error";

export const LARK_COMMAND_UPGRADE_HINT = "当前主机不支持指令任务，请升级并重启 daemon。";
export function larkCommandsQueryKey(serverId: string) {
  return ["lark-command-configs", serverId] as const;
}
export function larkCommandExecutionsQueryKey(serverId: string, configId: string) {
  return ["lark-command-executions", serverId, configId] as const;
}

function useCommandConnection(serverId: string, key: QueryKey) {
  const client = useHostRuntimeClient(serverId);
  const supported = useHostFeature(serverId, "larkCommandTasks");
  const connected = useHostRuntimeIsConnected(serverId) && Boolean(client);
  const enabled = supported && connected;
  const queryClient = useQueryClient();
  const owner = useMemo(
    () => ({ active: false, revision: 0, pending: false, client, enabled, key }),
    [client, enabled, key],
  );
  const [state, setState] = useState<{
    owner: typeof owner;
    pending: boolean;
    error: Error | null;
  } | null>(null);
  useEffect(() => {
    if (!enabled) return;
    owner.active = true;
    void queryClient.invalidateQueries({ queryKey: key });
    return () => {
      owner.active = false;
      void queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
    };
  }, [owner, enabled, queryClient, key]);
  const operate = useCallback(
    async <T>(
      request: () => Promise<{ error: string | null } & T>,
      apply: (result: T) => void,
      ready = true,
    ) => {
      if (!supported) throw new Error(LARK_COMMAND_UPGRADE_HINT);
      if (!client || !enabled || !owner.active) throw new Error("主机未连接，请连接后重试");
      if (!ready) throw new Error("指令任务事件订阅尚未就绪，请重新连接主机后重试");
      if (owner.pending) throw new Error("操作进行中，请稍候");
      owner.pending = true;
      const revision = owner.revision;
      setState({ owner, pending: true, error: null });
      try {
        const result = await request();
        if (result.error) throw new Error(result.error);
        if (owner.active && revision === owner.revision) {
          await queryClient.cancelQueries({ queryKey: key });
          if (owner.active && revision === owner.revision) apply(result);
        }
        return result;
      } catch (reason) {
        const error = new Error(larkCommandErrorMessage(reason));
        if (owner.active)
          setState({
            owner,
            pending: false,
            error,
          });
        throw error;
      } finally {
        owner.pending = false;
        if (owner.active)
          setState((current) =>
            current?.owner === owner ? { ...current, pending: false } : current,
          );
      }
    },
    [client, supported, enabled, owner, queryClient, key],
  );
  return {
    client,
    supported,
    connected,
    enabled,
    queryClient,
    owner,
    operate,
    isMutating: state?.owner === owner && state.pending,
    mutationError: state?.owner === owner ? state.error : null,
  };
}

export function useLarkCommands(serverId: string) {
  const key = useMemo(() => larkCommandsQueryKey(serverId), [serverId]);
  const connection = useCommandConnection(serverId, key);
  const { client, enabled, owner, queryClient, operate } = connection;
  const [readyOwner, setReadyOwner] = useState<typeof owner | null>(null);
  const [subscriptionError, setSubscriptionError] = useState<{
    owner: typeof owner;
    error: Error;
  } | null>(null);
  const ready = enabled && readyOwner === owner;
  const query = useReplicaQuery({
    queryKey: key,
    pushEvent: "channel.lark.command.changed",
    enabled: ready,
    retry: false,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("主机未连接");
      if (!ready) throw new Error("指令任务事件订阅尚未就绪");
      const result = await client.listLarkCommands({ signal });
      if (result.error) throw new Error(result.error);
      return result.configs;
    },
  });
  useEffect(() => {
    if (!client || !enabled) return;
    const unsubscribe = client.on("channel.lark.command.changed", (message) => {
      if (!owner.active) return;
      owner.revision += 1;
      // Cancel before replacement so a pre-push list cannot resurrect deleted configurations.
      void queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData(key, message.payload.configs);
    });
    const observation = client.observeEvents(["channel.lark.command.changed"]);
    void observation.ready
      .then(() => {
        if (!owner.active) return undefined;
        // A ready subscription closes the list/push race before the first snapshot request.
        void queryClient.invalidateQueries({ queryKey: key, refetchType: "none" });
        setReadyOwner(owner);
        return undefined;
      })
      .catch((reason: unknown) => {
        if (owner.active)
          setSubscriptionError({
            owner,
            error: new Error(`指令任务事件订阅失败：${larkCommandErrorMessage(reason)}`),
          });
      });
    return () => {
      unsubscribe();
      void observation.release().catch(() => undefined);
    };
  }, [client, enabled, owner, queryClient, key]);
  const apply = useCallback(
    (result: { configs: LarkCommandConfig[] }) => queryClient.setQueryData(key, result.configs),
    [queryClient, key],
  );
  return {
    supported: connection.supported,
    connected: connection.connected,
    configs: query.data ?? [],
    isLoading: (enabled && !ready && subscriptionError?.owner !== owner) || query.isLoading,
    isMutating: connection.isMutating,
    error:
      (subscriptionError?.owner === owner ? subscriptionError.error : null) ??
      connection.mutationError ??
      (query.error ? new Error(larkCommandErrorMessage(query.error)) : null),
    refresh: query.refetch,
    create: (config: LarkCommandConfigCreateInput) =>
      operate(() => client!.createLarkCommand(config), apply, ready),
    update: (id: string, config: LarkCommandConfigUpdateInput) =>
      operate(() => client!.updateLarkCommand(id, config), apply, ready),
    remove: (id: string) => operate(() => client!.deleteLarkCommand(id), apply, ready),
  };
}

export function useLarkCommandExecutions(serverId: string, configId: string) {
  const key = useMemo(
    () => larkCommandExecutionsQueryKey(serverId, configId),
    [serverId, configId],
  );
  const connection = useCommandConnection(serverId, key);
  const { client, enabled, queryClient, operate } = connection;
  const query = useFetchQuery({
    queryKey: key,
    dataShape: "list",
    staleTimeMs: 0,
    enabled: enabled && Boolean(configId),
    refetchInterval: 5000,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("主机未连接");
      const result = await client.listLarkCommandExecutions({ configId, signal });
      if (result.error) throw new Error(result.error);
      return result.executions;
    },
  });
  return {
    supported: connection.supported,
    connected: connection.connected,
    executions: query.isPlaceholderData ? [] : (query.data ?? []),
    isLoading: query.isLoading,
    isMutating: connection.isMutating,
    error:
      connection.mutationError ??
      (query.error ? new Error(larkCommandErrorMessage(query.error)) : null),
    refresh: query.refetch,
    pause: (ids: string[]) =>
      operate(
        () => client!.pauseLarkCommandExecutions(ids, { configId }),
        (result) => {
          queryClient.setQueryData(key, result.executions);
        },
      ),
    remove: (ids: string[]) =>
      operate(
        () => client!.deleteLarkCommandExecutions(ids, { configId }),
        (result) => {
          queryClient.setQueryData(key, result.executions);
        },
      ),
  };
}
