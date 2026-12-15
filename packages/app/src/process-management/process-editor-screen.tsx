import { useCallback, useEffect, useRef } from "react";
import { Text, View } from "react-native";
import type { ProcessConfig, ProcessManagementResult } from "@getpaseo/protocol/process-management";
import { Button } from "@/components/ui/button";
import { ProcessForm } from "./process-form";
import { useProcessManagement } from "./use-process-management";
import { processStyles as styles } from "./styles";

export function ProcessEditorPanel({
  data,
  processId,
  busy,
  onSave,
  onDone,
}: {
  data: ProcessManagementResult;
  processId?: string;
  busy: boolean;
  onSave: (config: ProcessConfig) => Promise<void>;
  onDone: () => void;
}) {
  const config = processId
    ? data.processes.find((item) => item.id === processId)?.config
    : undefined;
  if (processId && !config)
    return (
      <View style={styles.section}>
        <Text accessibilityRole="alert" style={styles.error}>
          该进程配置不存在或已删除。
        </Text>
        <Button onPress={onDone}>返回进程管理</Button>
      </View>
    );
  return (
    <ProcessForm
      config={config}
      busy={busy}
      autoStartSupported={data.capabilities.autoStart}
      ferryCapabilities={data.capabilities.ferry}
      onSave={onSave}
      onCancel={onDone}
    />
  );
}

function ConnectedProcessEditor({
  serverId,
  processId,
  onDone,
}: {
  serverId: string;
  processId?: string;
  onDone: () => void;
}) {
  const state = useProcessManagement(serverId);
  const { run } = state;
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const save = useCallback(
    async (config: ProcessConfig) => {
      await run({ type: "save", config });
      if (active.current) onDone();
    },
    [run, onDone],
  );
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
          {state.query.error?.message ?? "正在加载进程配置…"}
        </Text>
        {state.query.error && <Button onPress={retry}>重试</Button>}
      </View>
    );
  return (
    <ProcessEditorPanel
      data={state.query.data}
      processId={processId}
      busy={Boolean(state.busy)}
      onSave={save}
      onDone={onDone}
    />
  );
}

export function ProcessEditorScreen(props: {
  serverId: string;
  processId?: string;
  onDone: () => void;
}) {
  return (
    <ConnectedProcessEditor key={JSON.stringify([props.serverId, props.processId])} {...props} />
  );
}
