import { useCallback } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { SystemProcessPanel } from "./system-panel";
import { useSystemProcesses } from "./use-system-processes";
import { processStyles as styles } from "./styles";

function ConnectedSystemProcesses({ serverId }: { serverId: string }) {
  const state = useSystemProcesses(serverId);
  const { refetch } = state.query;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  if (!state.connected) return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
  if (state.supported === null) return <Text style={styles.muted}>正在读取主机能力…</Text>;
  if (!state.supported)
    return <Text style={styles.muted}>当前主机不支持进程管理，请升级 daemon。</Text>;
  if (!state.query.data)
    return (
      <View style={styles.section}>
        <Text style={state.query.error ? styles.error : styles.muted}>
          {state.query.error?.message ?? "正在检查系统进程与端口…"}
        </Text>
        {state.query.error && <Button onPress={retry}>重试</Button>}
      </View>
    );
  return (
    <SystemProcessPanel
      data={state.query.data}
      busy={state.busy}
      error={state.query.error?.message ?? null}
      onAction={state.run}
    />
  );
}
export function SystemProcessesScreen({ serverId }: { serverId: string }) {
  return <ConnectedSystemProcesses key={serverId} serverId={serverId} />;
}
