import { useCallback, useMemo } from "react";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  modelApiInvocationsQueryKey,
  modelApiStatusQueryKey,
  type ModelApiView,
} from "./model-api-model";

/**
 * B17 模型 API 只读状态数据 hook：通过 daemon-client 查询配置状态与调用列表。
 * 仅做只读展示，不含任何写操作。
 */
export function useModelApi(serverId: string) {
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const supported = useHostFeature(serverId, "modelApi");
  const enabled = Boolean(client) && isConnected && supported;

  const statusQuery = useFetchQuery({
    queryKey: modelApiStatusQueryKey(serverId),
    enabled,
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      return client.getModelApiStatus();
    },
  });
  const invocationsQuery = useFetchQuery({
    queryKey: modelApiInvocationsQueryKey(serverId),
    enabled,
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      return client.listModelApiInvocations();
    },
  });

  const refreshStatus = statusQuery.refetch;
  const refreshInvocations = invocationsQuery.refetch;
  const refresh = useCallback(async () => {
    if (!enabled) return;
    await Promise.all([refreshStatus(), refreshInvocations()]);
  }, [enabled, refreshStatus, refreshInvocations]);

  const view = useMemo<ModelApiView>(() => {
    if (!supported) return { kind: "unsupported" };
    if (!client || !isConnected) return { kind: "offline" };
    const error = statusQuery.error ?? invocationsQuery.error;
    if (error) {
      return { kind: "error", message: error instanceof Error ? error.message : String(error) };
    }
    if (!statusQuery.data || !invocationsQuery.data) return { kind: "loading" };
    if (!statusQuery.data.enabled || !statusQuery.data.view) return { kind: "disabled" };
    return {
      kind: "ready",
      status: statusQuery.data.view,
      invocations: invocationsQuery.data.invocations,
      isRefreshing: statusQuery.isFetching || invocationsQuery.isFetching,
    };
  }, [client, invocationsQuery, isConnected, statusQuery, supported]);

  return {
    view,
    refresh,
    isRefreshing: statusQuery.isFetching || invocationsQuery.isFetching,
  };
}
