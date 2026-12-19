import { useCallback, useMemo } from "react";
import type {
  ModelApiConfigView,
  ModelApiEditableConfig,
} from "@getpaseo/protocol/model-api/model-api-messages";
import { useFetchQuery } from "@/data/query";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import {
  modelApiConfigQueryKey,
  modelApiInvocationsQueryKey,
  modelApiStatusQueryKey,
  type ModelApiView,
} from "./model-api-model";

/**
 * B17 模型 API 数据 hook：查询配置、状态与调用列表，并提供页面保存配置入口。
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
  const configQuery = useFetchQuery({
    queryKey: modelApiConfigQueryKey(serverId),
    enabled,
    dataShape: "value",
    staleTimeMs: 15_000,
    queryFn: async () => {
      if (!client) throw new Error("主机未连接");
      return client.getModelApiConfig();
    },
  });

  const refreshStatus = statusQuery.refetch;
  const refreshInvocations = invocationsQuery.refetch;
  const refreshConfig = configQuery.refetch;
  const refresh = useCallback(async () => {
    if (!enabled) return;
    await Promise.all([refreshStatus(), refreshInvocations(), refreshConfig()]);
  }, [enabled, refreshConfig, refreshStatus, refreshInvocations]);

  const saveConfig = useCallback(
    async (
      config: ModelApiEditableConfig,
      clientToken?: string,
    ): Promise<{ config: ModelApiConfigView | null; error: string | null }> => {
      if (!client) return { config: null, error: "主机未连接" };
      const result = await client.saveModelApiConfig(config, clientToken);
      await refresh();
      return result;
    },
    [client, refresh],
  );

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
    config: configQuery.data?.config ?? null,
    configLoading: configQuery.isLoading,
    configError: configQuery.error,
    configReady: Boolean(configQuery.data),
    saveConfig,
    statusEnabled: statusQuery.data?.enabled ?? false,
    statusView: statusQuery.data?.view ?? null,
    invocations: invocationsQuery.data?.invocations ?? [],
  };
}
