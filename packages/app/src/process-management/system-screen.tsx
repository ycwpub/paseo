import { useCallback, useState } from "react";
import { Text, View } from "react-native";
import { Button } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { ProcessManagementScreen } from "./process-management-screen";
import { SystemProcessPanel, type SystemProcessView } from "./system-panel";
import { SystemCpuPanel, SystemDiskPanel } from "./system-resource-panels";
import { useSystemProcesses } from "./use-system-processes";
import { processStyles as styles } from "./styles";

type ProcessTab = SystemProcessView | "cpu" | "disk" | "managed";
const tabs = [
  { value: "processes", label: "运行进程", testID: "process-tab-processes" },
  { value: "ports", label: "监听端口", testID: "process-tab-ports" },
  { value: "cpu", label: "CPU", testID: "process-tab-cpu" },
  { value: "disk", label: "磁盘", testID: "process-tab-disk" },
  { value: "managed", label: "进程管理", testID: "process-tab-managed" },
] satisfies { value: ProcessTab; label: string; testID: string }[];

function ConnectedSystemProcesses({
  serverId,
  tab,
}: {
  serverId: string;
  tab: Exclude<ProcessTab, "managed">;
}) {
  const state = useSystemProcesses(serverId);
  const resourcesSupported = useHostFeatureAvailability(serverId, "systemResources");
  const { refetch } = state.query;
  const retry = useCallback(() => {
    void refetch();
  }, [refetch]);
  const resourceTab = tab === "cpu" || tab === "disk";
  if (!state.connected) return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
  if (state.supported === null) return <Text style={styles.muted}>正在读取主机能力…</Text>;
  if (!state.supported)
    return <Text style={styles.muted}>当前主机不支持系统进程检查，请升级 daemon。</Text>;
  if (resourceTab && resourcesSupported === null)
    return <Text style={styles.muted}>正在读取主机能力…</Text>;
  if (resourceTab && !resourcesSupported)
    return <Text style={styles.muted}>当前主机不支持主机资源检查，请升级 daemon。</Text>;
  if (!state.query.data)
    return (
      <View style={styles.section}>
        <Text style={state.query.error ? styles.error : styles.muted}>
          {state.query.error?.message ??
            (resourceTab ? "正在检查主机资源…" : "正在检查系统进程与端口…")}
        </Text>
        {state.query.error && <Button onPress={retry}>重试</Button>}
      </View>
    );
  if (tab === "cpu") return <SystemCpuPanel data={state.query.data} />;
  if (tab === "disk") return <SystemDiskPanel serverId={serverId} data={state.query.data} />;
  return (
    <SystemProcessPanel
      view={tab}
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
      <SegmentedControl options={tabs} value={tab} onValueChange={setTab} size="sm" fill />
      {tab === "managed" ? (
        <ProcessManagementScreen serverId={serverId} />
      ) : (
        <ConnectedSystemProcesses serverId={serverId} tab={tab} />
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
