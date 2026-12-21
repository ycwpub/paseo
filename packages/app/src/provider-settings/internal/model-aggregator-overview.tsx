import { useCallback, useEffect, useState } from "react";
import { router } from "expo-router";
import { Text, View } from "react-native";
import { SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import type { AggregatorMode } from "@getpaseo/protocol/model-aggregator";
import { useAggregatorHost } from "./model-aggregator-host";
import { ModelAggregatorModeCard } from "./model-aggregator-mode-card";
import { buildModelAggregatorSettingsRoute } from "@/utils/host-feature-routes";

const emptyStyle = { padding: 16 };

export function ModelAggregatorPanel({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "modelAggregator");
  const connected = useHostRuntimeIsConnected(serverId);
  const host = useAggregatorHost(serverId, supported && connected);
  const savedMode: AggregatorMode = host.status?.mode ?? host.status?.config?.mode ?? "local";
  const [mode, setMode] = useState<AggregatorMode>(savedMode);

  useEffect(() => {
    setMode(savedMode);
  }, [savedMode]);

  const openConfig = useCallback(() => {
    router.push(buildModelAggregatorSettingsRoute(serverId));
  }, [serverId]);

  if (!supported || (!connected && host.status === null)) return null;
  const sources = host.status?.targets ?? host.status?.config?.targets ?? [];
  return (
    <SettingsSection title="模型聚合代理" testID="model-aggregator-panel">
      <ModelAggregatorModeCard host={host} serverId={serverId} onModeChange={setMode} />
      {mode === "local" ? (
        <View>
          {sources.map((source) => (
            <SettingsRow
              key={source.id}
              label={source.name || source.id}
              hint={source.baseUrl}
              testID={`aggregator-source-${source.id}`}
            />
          ))}
          {sources.length === 0 ? (
            <Text style={emptyStyle}>{host.loadError ?? "尚未配置模型来源。"}</Text>
          ) : null}
          <SettingsRow label="模型聚合代理配置">
            <Button variant="outline" onPress={openConfig}>
              配置
            </Button>
          </SettingsRow>
        </View>
      ) : null}
    </SettingsSection>
  );
}
