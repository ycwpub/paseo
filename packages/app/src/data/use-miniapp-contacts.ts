import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { MiniappContactInput, MiniappDirectory } from "@getpaseo/protocol/messages";
import { useReplicaQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

const clientIds = new WeakMap<object, number>();
let nextClientId = 0;

function getClientId(client: object | null): number {
  if (!client) return 0;
  let id = clientIds.get(client);
  if (id === undefined) {
    id = ++nextClientId;
    clientIds.set(client, id);
  }
  return id;
}

// React Query applies this to both RPC results and direct push cache writes.
function keepLatestRevision(previous: unknown, next: unknown): unknown {
  if (
    previous &&
    next &&
    typeof previous === "object" &&
    typeof next === "object" &&
    "revision" in previous &&
    "revision" in next &&
    typeof previous.revision === "number" &&
    typeof next.revision === "number" &&
    previous.revision > next.revision
  ) {
    return previous;
  }
  return next;
}

export function miniappContactsError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (/[\u3400-\u9fff]/u.test(message)) return message;
  if (/duplicate|already exists|unique/i.test(message)) return "AppID 已存在，请使用其他 AppID";
  return "小程序通讯录操作失败，请重试。";
}

export interface UseMiniappContactsResult {
  directory: MiniappDirectory | null;
  scopeKey: string;
  supported: boolean;
  isConnected: boolean;
  isLoading: boolean;
  isMutating: boolean;
  error: string | null;
  refetch: () => Promise<void>;
  create: (input: MiniappContactInput) => Promise<boolean>;
  update: (id: string, input: MiniappContactInput) => Promise<boolean>;
  remove: (ids: string[]) => Promise<boolean>;
}

export function useMiniappContacts(serverId: string): UseMiniappContactsResult {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "miniappContacts");
  const queryClient = useQueryClient();
  const clientId = getClientId(client);
  const scopeKey = `${serverId}:${clientId}`;
  const queryKey = useMemo(() => ["miniapp-contacts", serverId, clientId], [serverId, clientId]);
  const [subscriptionAttempt, setSubscriptionAttempt] = useState(0);
  const scope = useMemo(
    () => ({
      client,
      serverId,
      supported,
      isConnected,
      subscriptionAttempt,
      active: false,
      pending: false,
    }),
    [client, serverId, supported, isConnected, subscriptionAttempt],
  );
  const [readyScope, setReadyScope] = useState<typeof scope | null>(null);
  const [subscriptionError, setSubscriptionError] = useState<{
    scope: typeof scope;
    message: string;
  } | null>(null);
  const current = useRef({ scope, isConnected, supported });
  current.current = { scope, isConnected, supported };
  const [mutationScope, setMutationScope] = useState<typeof scope | null>(null);
  const enabled = Boolean(supported && client && isConnected);
  const subscriptionReady = readyScope === scope;
  const queryEnabled = enabled && subscriptionReady;
  const subscriptionMessage = subscriptionError?.scope === scope ? subscriptionError.message : null;
  const isCurrent = useCallback(
    () =>
      scope.active &&
      current.current.scope === scope &&
      current.current.isConnected &&
      current.current.supported,
    [scope],
  );
  const query = useReplicaQuery<MiniappDirectory>({
    queryKey,
    pushEvent: "channel.miniapp.directory.changed",
    enabled: queryEnabled,
    retry: false,
    structuralSharing: keepLatestRevision,
    queryFn: async ({ signal }) => {
      if (!client) throw new Error("Host 已断开连接");
      const result = await client.listMiniappContacts();
      if (signal.aborted || !isCurrent()) throw new Error("Host 连接已变化，请重试。");
      if (result.error) throw new Error(miniappContactsError(result.error));
      if (!result.directory) throw new Error("暂时无法读取小程序通讯录，请重试。");
      return result.directory;
    },
  });
  useEffect(() => {
    scope.active = true;
    if (!enabled || !client)
      return () => {
        scope.active = false;
      };
    let disposed = false;
    const unsubscribe = client.on("channel.miniapp.directory.changed", (message) => {
      if (!disposed && isCurrent()) queryClient.setQueryData(queryKey, message.payload.directory);
    });
    const observation = client.observeEvents(["channel.miniapp.directory.changed"]);
    void observation.ready
      .then(() => {
        if (!disposed && isCurrent()) setReadyScope(scope);
        return undefined;
      })
      .catch((failure: unknown) => {
        if (!disposed && isCurrent())
          setSubscriptionError({ scope, message: miniappContactsError(failure) });
      });
    return () => {
      disposed = true;
      scope.active = false;
      unsubscribe();
      void observation.release().catch(() => undefined);
    };
  }, [client, enabled, isCurrent, queryClient, queryKey, scope]);
  const queryRefetch = query.refetch;
  useEffect(() => {
    if (!queryEnabled) return;
    void queryRefetch();
    return () => {
      void queryClient.cancelQueries({ queryKey, exact: true });
    };
  }, [queryEnabled, queryClient, queryKey, queryRefetch]);

  const mutate = useCallback(
    async (
      operation: () => ReturnType<NonNullable<typeof client>["createMiniappContact"]>,
    ): Promise<boolean> => {
      if (!supported) throw new Error("请更新 Host 以使用小程序联系人。");
      if (!client || !isCurrent()) throw new Error("Host 已断开连接，连接恢复后可继续保存。");
      if (scope.pending) throw new Error("操作进行中，请稍候。");
      scope.pending = true;
      setMutationScope(scope);
      try {
        const result = await operation();
        if (!isCurrent()) return false;
        if (result.error) throw new Error(miniappContactsError(result.error));
        if (!result.directory) throw new Error("暂时无法保存小程序通讯录，请重试。");
        queryClient.setQueryData(queryKey, result.directory);
        return true;
      } catch (failure) {
        if (!isCurrent()) return false;
        throw failure;
      } finally {
        scope.pending = false;
        if (scope.active && current.current.scope === scope) setMutationScope(null);
      }
    },
    [client, isCurrent, queryClient, queryKey, scope, supported],
  );
  const create = useCallback(
    (input: MiniappContactInput) =>
      mutate(() => {
        if (!client) throw new Error("Host 已断开连接");
        return client.createMiniappContact(input);
      }),
    [client, mutate],
  );
  const update = useCallback(
    (id: string, input: MiniappContactInput) =>
      mutate(() => {
        if (!client) throw new Error("Host 已断开连接");
        return client.updateMiniappContact(id, input);
      }),
    [client, mutate],
  );
  const remove = useCallback(
    (ids: string[]) =>
      mutate(() => {
        if (!client) throw new Error("Host 已断开连接");
        return client.deleteMiniappContacts(ids);
      }),
    [client, mutate],
  );
  const refetch = useCallback(async () => {
    if (!enabled) return;
    if (subscriptionMessage) {
      setSubscriptionAttempt((attempt) => attempt + 1);
      return;
    }
    if (subscriptionReady) await queryRefetch();
  }, [enabled, queryRefetch, subscriptionMessage, subscriptionReady]);
  return {
    directory: supported ? (query.data ?? null) : null,
    scopeKey,
    supported,
    isConnected,
    isLoading: enabled && !subscriptionMessage && (!subscriptionReady || query.isPending),
    isMutating: mutationScope === scope,
    error: subscriptionMessage ?? (query.error ? miniappContactsError(query.error) : null),
    refetch,
    create,
    update,
    remove,
  };
}
