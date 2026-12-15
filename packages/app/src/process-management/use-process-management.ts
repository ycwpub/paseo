import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { manageProcess } from "@getpaseo/client";
import type { ProcessManagementAction } from "@getpaseo/protocol/process-management";
import { useFetchQuery } from "@/data/query";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { enqueueProcessSubscription } from "./process-subscription";

export function useProcessManagement(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeatureAvailability(serverId, "processManagement");
  const cache = useQueryClient();
  const key = useMemo(() => ["process-management", serverId] as const, [serverId]);
  const owner = useMemo(
    () => ({ active: true, pending: false, revision: 0, client, connected, serverId }),
    [client, connected, serverId],
  );
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
    };
  }, [owner]);
  const [busy, setBusy] = useState<{ owner: typeof owner; key: string } | null>(null);
  const [error, setError] = useState<{ owner: typeof owner; message: string } | null>(null);
  const enabled = Boolean(client) && connected && supported === true;
  useEffect(() => {
    if (!enabled || !client) return;
    let active = true;
    let subscriptionId: string | undefined;
    const initialRevision = owner.revision;
    const unsubscribe = client.subscribeRawMessages((message) => {
      if (
        message.type === "process_management.changed" &&
        message.payload.subscriptionId === subscriptionId &&
        active &&
        owner.active &&
        !owner.pending
      ) {
        const revision = owner.revision;
        void cache.cancelQueries({ queryKey: key }).then(() => {
          if (active && owner.active && !owner.pending && revision === owner.revision)
            cache.setQueryData(key, message.payload.result);
          return null;
        });
      }
    });
    void enqueueProcessSubscription(client, true).then(
      (result) => {
        if (!active || !owner.active) return null;
        subscriptionId = result.subscriptionId;
        if (!owner.pending && initialRevision === owner.revision) cache.setQueryData(key, result);
        return null;
      },
      () => {
        /* Periodic status reads also report connection errors. */
      },
    );
    return () => {
      active = false;
      unsubscribe();
      void enqueueProcessSubscription(client, false).catch(() => {});
    };
  }, [cache, client, enabled, key, owner]);
  const query = useFetchQuery({
    queryKey: key,
    enabled: enabled && busy?.owner !== owner,
    dataShape: "value",
    staleTimeMs: 2000,
    refetchInterval: 5000,
    retry: false,
    queryFn: async () => {
      if (!client || !owner.active) throw new Error("主机未连接");
      const result = await manageProcess(client, { type: "list" });
      if (!owner.active) throw new Error("主机连接已变更");
      return result;
    },
  });
  const run = useCallback(
    async (action: ProcessManagementAction) => {
      if (!enabled || !client || !owner.active) throw new Error("主机未连接或不支持进程管理");
      if (action.type === "logs") {
        const result = await manageProcess(client, action);
        if (!owner.active) throw new Error("主机连接已变更");
        return result;
      }
      if (owner.pending) throw new Error("请等待当前操作完成");
      owner.pending = true;
      owner.revision++;
      setBusy({ owner, key: "id" in action ? action.id : action.type });
      setError(null);
      try {
        await cache.cancelQueries({ queryKey: key });
        const result = await manageProcess(client, action);
        if (!owner.active) throw new Error("主机连接已变更");
        await cache.cancelQueries({ queryKey: key });
        if (!owner.active) throw new Error("主机连接已变更");
        cache.setQueryData(key, result);
        return result;
      } catch (e) {
        if (owner.active) setError({ owner, message: e instanceof Error ? e.message : String(e) });
        throw e;
      } finally {
        owner.pending = false;
        if (owner.active) setBusy(null);
      }
    },
    [cache, client, enabled, key, owner],
  );
  return {
    query,
    connected,
    supported,
    run,
    busy: busy?.owner === owner ? busy.key : null,
    error: error?.owner === owner ? error.message : null,
  };
}
