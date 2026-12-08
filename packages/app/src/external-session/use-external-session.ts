import { useCallback, useMemo, useState } from "react";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type {
  ExternalSessionAttachInput,
  ExternalSessionBindingView,
  ExternalSessionDescriptorView,
  ExternalSessionProcessIdentity,
  ExternalSessionSendInput,
} from "@getpaseo/protocol/external-session/external-session-messages";

/** 从绑定推导进程身份快照（供受控输入 send 重核身份）。 */
export function bindingToIdentity(
  binding: ExternalSessionBindingView,
): ExternalSessionProcessIdentity {
  return {
    pid: binding.pid,
    startTime: binding.startTime,
    executable: binding.executable,
    uid: binding.uid,
    sourceEndpoint: binding.sourceEndpoint,
    nativeSession: binding.nativeSession,
  };
}

function discoverQueryKey(serverId: string) {
  return ["external-session", serverId, "discover"] as const;
}

function listQueryKey(serverId: string) {
  return ["external-session", serverId, "bindings"] as const;
}

export type ExternalSessionView =
  | { kind: "unsupported" }
  | { kind: "offline" }
  | { kind: "loading" }
  | { kind: "error"; message: string }
  | {
      kind: "ready";
      sessions: ExternalSessionDescriptorView[];
      bindings: ExternalSessionBindingView[];
      isRefreshing: boolean;
    };

/** 受控输入 send 的友好入参：由调用方提供 bindingId 与输入文本，游标/快照从绑定推导。 */
export interface ExternalSessionSendParams {
  bindingId: string;
  input: string;
}

export function useExternalSession(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "externalSession");
  const enabled = Boolean(client) && isConnected && supported;

  const discoverQuery = useFetchQuery({
    queryKey: discoverQueryKey(serverId),
    enabled,
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      return client.discoverExternalSessions();
    },
  });
  const listQuery = useFetchQuery({
    queryKey: listQueryKey(serverId),
    enabled,
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      return client.listExternalSessionBindings();
    },
  });

  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set());
  const [actionError, setActionError] = useState<string | null>(null);

  const refetchDiscover = discoverQuery.refetch;
  const refetchList = listQuery.refetch;

  const runAction = useCallback(
    async <T>(key: string, action: () => Promise<T>): Promise<T> => {
      if (!enabled) throw new Error("主机未连接");
      setPendingKeys((prev) => new Set(prev).add(key));
      setActionError(null);
      try {
        return await action();
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
        throw error;
      } finally {
        setPendingKeys((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [enabled],
  );

  const attach = useCallback(
    (input: ExternalSessionAttachInput) =>
      runAction("attach", async () => {
        if (!client) throw new Error("主机未连接");
        const payload = await client.attachExternalSession(input);
        await refetchList();
        return payload.outcome;
      }),
    [client, refetchList, runAction],
  );

  const detach = useCallback(
    (bindingId: string) =>
      runAction(`detach:${bindingId}`, async () => {
        if (!client) throw new Error("主机未连接");
        const payload = await client.detachExternalSession(bindingId);
        await refetchList();
        return payload.detached;
      }),
    [client, refetchList, runAction],
  );

  const send = useCallback(
    (params: ExternalSessionSendParams) =>
      runAction(`send:${params.bindingId}`, async () => {
        const binding = listQuery.data?.bindings.find(
          (item) => item.bindingId === params.bindingId,
        );
        if (!binding) {
          return { ok: false as const, reason: "not-found" as const };
        }
        if (!client) throw new Error("主机未连接");
        const input: ExternalSessionSendInput = {
          bindingId: binding.bindingId,
          input: params.input,
          expectedGeneration: binding.generation,
          expectedCursor: binding.cursor,
          snapshot: bindingToIdentity(binding),
        };
        const payload = await client.sendExternalSessionInput(input);
        await refetchList();
        return payload.outcome;
      }),
    [client, listQuery.data, refetchList, runAction],
  );

  const refresh = useCallback(async () => {
    if (!enabled) return;
    await Promise.all([refetchDiscover(), refetchList()]);
  }, [enabled, refetchDiscover, refetchList]);

  const view = useMemo<ExternalSessionView>(() => {
    if (!supported) return { kind: "unsupported" };
    if (!client || !isConnected) return { kind: "offline" };
    const error = discoverQuery.error ?? listQuery.error;
    if (error) {
      return { kind: "error", message: error instanceof Error ? error.message : String(error) };
    }
    if (!discoverQuery.data || !listQuery.data) return { kind: "loading" };
    return {
      kind: "ready",
      sessions: discoverQuery.data.sessions,
      bindings: listQuery.data.bindings,
      isRefreshing: discoverQuery.isFetching || listQuery.isFetching,
    };
  }, [client, discoverQuery, isConnected, listQuery, supported]);

  return {
    view,
    refresh,
    isRefreshing: discoverQuery.isFetching || listQuery.isFetching,
    pending: pendingKeys,
    actionError,
    attach,
    detach,
    send,
  };
}
