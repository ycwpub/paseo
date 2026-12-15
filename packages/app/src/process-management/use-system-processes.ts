import { useCallback, useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { manageProcess } from "@getpaseo/client";
import type { ProcessManagementAction } from "@getpaseo/protocol/process-management";
import { useFetchQuery } from "@/data/query";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function useSystemProcesses(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeatureAvailability(serverId, "systemProcesses");
  const cache = useQueryClient();
  const key = useMemo(() => ["system-processes", serverId] as const, [serverId]);
  const owner = useMemo(
    () => ({ active: true, pending: false, client, connected, serverId }),
    [client, connected, serverId],
  );
  const [busy, setBusy] = useState<typeof owner | null>(null);
  useEffect(() => {
    owner.active = true;
    return () => {
      owner.active = false;
    };
  }, [owner]);
  const enabled = Boolean(client) && connected && supported === true;
  const query = useFetchQuery({
    queryKey: key,
    enabled: enabled && busy !== owner,
    dataShape: "value",
    staleTimeMs: 2000,
    refetchInterval: 5000,
    retry: false,
    queryFn: async () => {
      if (!client || !owner.active) throw new Error("主机未连接");
      const result = await manageProcess(client, { type: "system-list" });
      if (!owner.active) throw new Error("主机连接已变更");
      if (!result.system) throw new Error("当前主机不支持系统进程检查，请升级 daemon");
      return result.system;
    },
  });
  const run = useCallback(
    async (action: ProcessManagementAction) => {
      if (!client || !enabled || !owner.active) throw new Error("主机未连接");
      if (owner.pending) throw new Error("请等待当前操作完成");
      owner.pending = true;
      setBusy(owner);
      try {
        await cache.cancelQueries({ queryKey: key });
        const result = await manageProcess(client, action);
        if (!owner.active) throw new Error("主机连接已变更");
        if (!result.system) throw new Error("当前主机不支持系统进程检查，请升级 daemon");
        await cache.cancelQueries({ queryKey: key });
        if (!owner.active) throw new Error("主机连接已变更");
        cache.setQueryData(key, result.system);
      } finally {
        owner.pending = false;
        if (owner.active) setBusy(null);
      }
    },
    [cache, client, enabled, key, owner],
  );
  return { query, run, connected, supported, busy: busy === owner };
}
