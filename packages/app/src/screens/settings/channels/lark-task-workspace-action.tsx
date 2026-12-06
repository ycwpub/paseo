import { useCallback, useEffect, useRef, useState } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { settingsStyles } from "@/styles/settings";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { normalizeWorkspaceOpaqueId } from "@/utils/workspace-identity";

function readWorkspaceId(serverId: string, agentId: string): string | null {
  const session = useSessionStore.getState().sessions[serverId];
  return normalizeWorkspaceOpaqueId(
    session?.agents.get(agentId)?.workspaceId ?? session?.agentDetails.get(agentId)?.workspaceId,
  );
}

export function LarkTaskWorkspaceAction({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string | null;
}) {
  const [error, setError] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);
  const request = useRef<symbol | null>(null);
  useEffect(() => {
    setOpening(false);
    setError(null);
    return () => {
      request.current = null;
    };
  }, [serverId, agentId]);
  const open = useCallback(async () => {
    if (!agentId || request.current) return;
    const token = Symbol();
    request.current = token;
    setOpening(true);
    setError(null);
    try {
      let workspaceId = readWorkspaceId(serverId, agentId);
      if (!workspaceId) {
        const runtime = getHostRuntimeStore();
        await runtime.prepareAgentRoute(serverId, agentId);
        if (request.current !== token) return;
        workspaceId = readWorkspaceId(serverId, agentId);
        if (!workspaceId) {
          const client = runtime.getClient(serverId);
          if (!client) throw new Error("目标主机未连接，请连接后重试");
          const result = await client.fetchAgent({ agentId });
          if (request.current !== token) return;
          workspaceId = normalizeWorkspaceOpaqueId(result?.agent?.workspaceId);
        }
      }
      if (!workspaceId) throw new Error("未找到此任务的 Agent 或 workspace");
      navigateToAgent({ serverId, agentId, workspaceId, pin: true, asTab: true });
    } catch (reason) {
      if (request.current === token) {
        setError(
          `打开 workspace 失败：${reason instanceof Error ? reason.message : String(reason)}`,
        );
      }
    } finally {
      if (request.current === token) {
        request.current = null;
        setOpening(false);
      }
    }
  }, [serverId, agentId]);
  const onPress = useCallback(() => void open(), [open]);

  return (
    <View style={styles.action}>
      <Button
        size="sm"
        variant="outline"
        onPress={onPress}
        loading={opening}
        disabled={!agentId || opening}
        accessibilityHint={
          !agentId ? "任务尚未关联 Agent" : "打开此任务的 workspace 并定位到 Agent"
        }
      >
        打开 workspace
      </Button>
      {!agentId ? <Text style={settingsStyles.rowHint}>任务尚未关联 Agent</Text> : null}
      {error ? <Text style={settingsStyles.rowError}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  action: { alignItems: "flex-start", maxWidth: "100%" },
});
