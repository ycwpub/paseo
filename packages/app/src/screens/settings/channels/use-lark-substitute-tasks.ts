import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { LarkSubstituteTask, LarkSubstituteTaskScanRange } from "@getpaseo/protocol/messages";
import { useFetchQuery } from "@/data/query";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { runLarkSubstituteScan } from "./lark-substitute-scan-runner";
import type { LarkSubstituteScanJob } from "@getpaseo/protocol/messages";

function queryKey(serverId: string, modeId: string) {
  return ["lark-substitute-tasks", serverId, modeId] as const;
}

export function useLarkSubstituteTasks(
  serverId: string,
  modeId: string,
  enabled = true,
  personal = false,
) {
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supportsUnifiedTasks = useHostFeature(serverId, "larkUnifiedTasks");
  const supportsPersonalScanJobs = useHostFeature(serverId, "larkPersonalSubstituteScanJobs");
  const supportsScanTargets = useHostFeature(serverId, "larkPersonalSubstituteScanTargets");
  const scanController = useRef<AbortController | null>(null);
  const [scanProgress, setScanProgress] = useState<LarkSubstituteScanJob | null>(null);
  useEffect(() => {
    setScanProgress(null);
    return () => {
      scanController.current?.abort();
      scanController.current = null;
    };
  }, [client, modeId, serverId, connected, enabled]);
  const queryClient = useQueryClient();
  const key = useMemo(() => queryKey(serverId, modeId), [modeId, serverId]);
  const query = useFetchQuery({
    queryKey: key,
    enabled: enabled && connected && Boolean(client) && Boolean(modeId),
    refetchInterval: 3_000,
    dataShape: "list",
    staleTimeMs: 2_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      const result = await client.listLarkSubstituteTasks({ modeId });
      if (result.error) throw new Error(result.error);
      return result.tasks;
    },
  });
  const mutation = useMutation({
    mutationFn: async (operation: () => Promise<LarkSubstituteTask[]>) => operation(),
    onSuccess: (tasks) => queryClient.setQueryData(key, tasks),
  });
  const scanMutation = useMutation({
    mutationFn: async (scanRange: LarkSubstituteTaskScanRange) => {
      if (!client) throw new Error("主机未连接");
      if (scanRange.targets && (!personal || !supportsScanTargets))
        throw new Error("当前主机不支持指定会话扫描，请更新主机");
      if (scanController.current) throw new Error("当前替身正在扫描");
      const controller = new AbortController();
      scanController.current = controller;
      setScanProgress(null);
      const result = await runLarkSubstituteScan({
        scan: (options) => client.scanLarkSubstituteTasks(options),
        modeId,
        scanRange,
        background: personal && supportsPersonalScanJobs,
        signal: controller.signal,
        onProgress: (snapshot) => {
          setScanProgress(snapshot.job ?? null);
          queryClient.setQueryData(key, snapshot.tasks);
        },
      }).finally(() => {
        if (scanController.current === controller) {
          scanController.current = null;
          setScanProgress((previous) => (previous?.status === "running" ? null : previous));
        }
      });
      return {
        enabledModeCount: result.enabledModeCount,
        groupScanCount: result.groupScanCount,
        privateScanCount: result.privateScanCount,
      };
    },
  });

  const pauseTasks = useCallback(
    async (taskIds: string[]) => {
      if (!client) throw new Error("主机未连接");
      return mutation.mutateAsync(async () => {
        const result = await client.pauseLarkSubstituteTasks({ modeId, taskIds });
        if (result.error) throw new Error(result.error);
        return result.tasks;
      });
    },
    [client, modeId, mutation],
  );

  const deleteTasks = useCallback(
    async (taskIds: string[]) => {
      if (!client) throw new Error("主机未连接");
      return mutation.mutateAsync(async () => {
        const result = await client.deleteLarkSubstituteTasks({ modeId, taskIds });
        if (result.error) throw new Error(result.error);
        return result.tasks;
      });
    },
    [client, modeId, mutation],
  );

  const retryTasks = useCallback(
    async (taskIds: string[]) => {
      if (!client) throw new Error("主机未连接");
      return mutation.mutateAsync(async () => {
        const result = await client.retryLarkSubstituteTasks({ modeId, taskIds });
        if (result.error) throw new Error(result.error);
        return result.tasks;
      });
    },
    [client, modeId, mutation],
  );

  return {
    supportsUnifiedTasks,
    supportsScanTargets,
    reviewTask: async (taskId: string, decision: "save" | "send" | "discard", body?: string) => {
      if (!client) throw new Error("主机未连接");
      return mutation.mutateAsync(async () => {
        const result = await client.reviewLarkSubstituteTask(modeId, taskId, decision, body);
        if (result.error) throw new Error(result.error);
        return result.tasks;
      });
    },
    tasks: (query.data ?? []) as LarkSubstituteTask[],
    isLoading: query.isLoading,
    isMutating: mutation.isPending,
    error: query.error ?? mutation.error,
    isScanning: scanMutation.isPending,
    scanError: scanMutation.error,
    scanNow: scanMutation.mutateAsync,
    scanProgress,
    cancelScan: () => scanController.current?.abort(),
    pauseTasks,
    retryTasks,
    deleteTasks,
  };
}
