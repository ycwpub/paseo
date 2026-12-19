import { useCallback, useEffect, useState } from "react";
import { router } from "expo-router";
import { Text } from "react-native";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { buildSettingsHostSectionRoute } from "@/utils/host-feature-routes";

const statusStyle = { paddingHorizontal: 16, paddingBottom: 12 };

function statusLabel(enabled: boolean | null, error: string | null): string {
  if (error) return error;
  if (enabled === null) return "读取中…";
  return enabled ? "已开启" : "未开启";
}

export function ModelApiEntryPanel({ serverId }: { serverId: string }) {
  const supported = useHostFeature(serverId, "modelApi");
  const connected = useHostRuntimeIsConnected(serverId);
  const client = useHostRuntimeClient(serverId);
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!client || !supported || !connected) return;
    try {
      const payload = await client.getModelApiStatus();
      setEnabled(payload.enabled);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }, [client, connected, supported]);

  useEffect(() => {
    if (!supported || !connected) return;
    void refresh();
    const timer = setInterval(() => void refresh(), 3000);
    return () => clearInterval(timer);
  }, [connected, refresh, supported]);

  const openSettings = useCallback(() => {
    router.push(buildSettingsHostSectionRoute(serverId, "model-api"));
  }, [serverId]);

  if (!supported || (!connected && enabled === null)) return null;
  const status = statusLabel(enabled, error);
  return (
    <SettingsSection title="对外提供 Agent 能力" testID="model-api-entry-panel">
      <SettingsCard>
        <SettingsRow
          label="对外提供 Agent 能力"
          hint="开启后本机其他程序可通过 loopback Agent API（兼容 Chat Completions）调用本机 Agent 能力。"
        >
          <Button variant="outline" onPress={openSettings}>
            配置
          </Button>
        </SettingsRow>
        <Text style={statusStyle} testID="model-api-entry-status">
          状态：{status}
        </Text>
      </SettingsCard>
    </SettingsSection>
  );
}
