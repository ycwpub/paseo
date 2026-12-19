import { useCallback, useEffect, useState } from "react";
import { router } from "expo-router";
import { Text } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { ModelAggregatorStatus } from "@getpaseo/protocol/model-aggregator";
import { buildModelAggregatorSettingsRoute } from "@/utils/host-feature-routes";

const emptyStyle = { padding: 16 };

export function ModelAggregatorPanel({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "modelAggregator");
  const connected = useHostRuntimeIsConnected(serverId);
  const client = useHostRuntimeClient(serverId);
  const [status, setStatus] = useState<ModelAggregatorStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!client || !supported || !connected) return;
    try {
      const payload = await client.requestModelAggregator({ type: "status" });
      if (payload.result) {
        setStatus(payload.result);
        setLoadError(null);
      } else {
        setLoadError(payload.error ?? "读取聚合状态失败。");
      }
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : String(error));
    }
  }, [client, connected, supported]);

  useEffect(() => {
    if (!supported || !connected) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 2000);
    return () => clearInterval(timer);
  }, [connected, refresh, supported]);

  const openConfig = useCallback(() => {
    router.push(buildModelAggregatorSettingsRoute(serverId));
  }, [serverId]);

  if (!supported || (!connected && status === null)) return null;
  const sources = status?.targets ?? status?.config?.targets ?? [];
  return (
    <SettingsSection title="模型聚合透明代理" testID="model-aggregator-panel">
      <SettingsCard>
        {sources.map((source) => (
          <SettingsRow
            key={source.id}
            label={source.name || source.id}
            hint={source.baseUrl}
            testID={`aggregator-source-${source.id}`}
          />
        ))}
        {sources.length === 0 ? (
          <Text style={emptyStyle}>{loadError ?? "尚未配置模型来源。"}</Text>
        ) : null}
        <SettingsRow label="模型聚合透明代理配置">
          <Button variant="outline" onPress={openConfig}>
            配置
          </Button>
        </SettingsRow>
      </SettingsCard>
    </SettingsSection>
  );
}
