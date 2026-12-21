import { useCallback, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { manageProcess } from "@getpaseo/client";
import { useFetchQuery } from "@/data/query";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";

export function useDiskCleanupScan(serverId: string, enabled: boolean) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeatureAvailability(serverId, "systemResources");
  const cache = useQueryClient();
  const key = useMemo(() => ["system-disk-scan", serverId] as const, [serverId]);
  const active = Boolean(client) && connected && supported === true && enabled;
  const [rescanning, setRescanning] = useState(false);
  const [rescanError, setRescanError] = useState<string | null>(null);
  const query = useFetchQuery({
    queryKey: key,
    enabled: active,
    dataShape: "value",
    staleTimeMs: 60_000,
    retry: false,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const result = await manageProcess(client, { type: "system-disk-scan" });
      if (!result.diskScan) throw new Error("当前主机不支持磁盘清理分析，请升级 daemon");
      return result.diskScan;
    },
  });
  const rescan = useCallback(async () => {
    if (!client || !active) throw new Error("主机未连接或不支持主机资源检查");
    setRescanning(true);
    setRescanError(null);
    try {
      const result = await manageProcess(client, { type: "system-disk-scan", refresh: true });
      if (!result.diskScan) throw new Error("当前主机不支持磁盘清理分析，请升级 daemon");
      cache.setQueryData(key, result.diskScan);
      return result.diskScan;
    } catch (failure) {
      setRescanError(failure instanceof Error ? failure.message : String(failure));
      throw failure;
    } finally {
      setRescanning(false);
    }
  }, [active, cache, client, key]);
  return {
    scan: query.data ?? null,
    scanning: query.isFetching || rescanning,
    error: rescanError ?? query.error?.message ?? null,
    rescan,
  };
}
