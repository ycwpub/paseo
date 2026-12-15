import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ProcessManagementScreen } from "./process-management-screen";
import { SystemProcessPanel, type SystemProcessView } from "./system-panel";
import { useSystemProcesses } from "./use-system-processes";
import { processStyles as styles } from "./styles";

type ProcessTab = SystemProcessView | "managed";
const tabs = [
  { value: "processes", label: "运行进程", testID: "process-tab-processes" },
  { value: "ports", label: "监听端口", testID: "process-tab-ports" },
  { value: "managed", label: "进程管理", testID: "process-tab-managed" },
] satisfies { value: ProcessTab; label: string; testID: string }[];

function ConnectedSystemProcesses({
  serverId,
  view,
}: {
  serverId: string;
  view: SystemProcessView;
}) {
  const state = useSystemProcesses(serverId);
  const { refetch } = state.query;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  if (!state.connected) return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
  if (state.supported === null) return <Text style={styles.muted}>正在读取主机能力…</Text>;
  if (!state.supported)
    return <Text style={styles.muted}>当前主机不支持系统进程检查，请升级 daemon。</Text>;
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
      view={view}
      data={state.query.data}
      busy={state.busy}
      error={state.query.error?.message ?? null}
      onAction={state.run}
    />
  );
}
function ProcessTabs({ serverId, initialTab }: { serverId: string; initialTab: ProcessTab }) {
  const [tab, setTab] = useState(initialTab);
  return (
    <View style={styles.section}>
      <SegmentedControl options={tabs} value={tab} onValueChange={setTab} fill />
      {tab === "managed" ? (
        <ProcessManagementScreen serverId={serverId} />
      ) : (
        <ConnectedSystemProcesses serverId={serverId} view={tab} />
      )}
    </View>
  );
}

export function SystemProcessesScreen({
  serverId,
  initialTab = "processes",
}: {
  serverId: string;
  initialTab?: ProcessTab;
}) {
  return (
    <ProcessTabs key={`${serverId}:${initialTab}`} serverId={serverId} initialTab={initialTab} />
  );
}
