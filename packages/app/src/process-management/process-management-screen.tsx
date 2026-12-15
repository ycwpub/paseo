import { useCallback } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { ProcessManagementPanel } from "./process-panel";
import { useProcessManagement } from "./use-process-management";
import { processStyles as styles } from "./styles";

function ConnectedProcessManagement({ serverId }: { serverId: string }) {
  const state = useProcessManagement(serverId);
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
          {state.query.error?.message ?? "正在加载进程状态…"}
        </Text>
        {state.query.error && <Button onPress={retry}>重试</Button>}
      </View>
    );
  return (
    <ProcessManagementPanel
      serverId={serverId}
      data={state.query.data}
      busy={state.busy}
      error={state.error ?? state.query.error?.message ?? null}
      onAction={state.run}
    />
  );
}

export function ProcessManagementScreen({ serverId }: { serverId: string }) {
  return <ConnectedProcessManagement key={serverId} serverId={serverId} />;
}
