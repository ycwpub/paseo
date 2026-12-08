import { useCallback } from "react";
import { StyleSheet } from "react-native-unistyles";
import { Text, View } from "react-native";
import type {
  ModelApiInvocationView,
  ModelApiStatusView,
} from "@getpaseo/protocol/model-api/model-api-messages";
import { Button } from "@/components/ui/button";
import {
  MODEL_API_STATUS_LABELS,
  formatModelApiBytes,
  formatModelApiTimestamp,
} from "./model-api-model";
import { useModelApi } from "./use-model-api";

const styles = StyleSheet.create((theme) => ({
  section: { gap: theme.spacing[3], marginBottom: theme.spacing[6] },
  heading: { color: theme.colors.foreground, fontSize: 18, fontWeight: "600" },
  text: { color: theme.colors.foreground, fontSize: theme.fontSize.sm },
  muted: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  row: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[3] },
  item: { gap: theme.spacing[1] },
}));

function StatusField({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.item}>
      <Text style={styles.muted}>{label}</Text>
      <Text style={styles.text}>{value}</Text>
    </View>
  );
}

function ConfigStatusView({ status }: { status: ModelApiStatusView }) {
  return (
    <View style={styles.section} testID="model-api-status">
      <Text style={styles.heading}>配置状态</Text>
      <View style={styles.row}>
        <StatusField label="Provider" value={status.provider} />
        <StatusField label="Provider 受支持" value={status.providerSupported ? "是" : "否"} />
        <StatusField label="Client Token" value={status.clientTokenSet ? "已设置" : "未设置"} />
        <StatusField label="请求体上限" value={formatModelApiBytes(status.maxBodyBytes)} />
        <StatusField label="最大并发" value={String(status.maxConcurrency)} />
        <StatusField label="默认 deadline" value={`${status.defaultDeadlineMs} ms`} />
      </View>
      <Text style={styles.text}>
        {`已授权别名: ${status.grantAliases.length > 0 ? status.grantAliases.join(", ") : "（无）"}`}
      </Text>
    </View>
  );
}

function InvocationRow({ invocation }: { invocation: ModelApiInvocationView }) {
  return (
    <View style={styles.item} testID={`model-api-invocation-${invocation.id}`}>
      <Text style={styles.text}>
        {`${invocation.model} · ${MODEL_API_STATUS_LABELS[invocation.status]}`}
      </Text>
      <Text style={styles.muted}>
        {`创建 ${formatModelApiTimestamp(invocation.createdAt)} · 截止 ${formatModelApiTimestamp(invocation.deadlineAt)}`}
      </Text>
      {invocation.error !== null && <Text style={styles.text}>{`错误: ${invocation.error}`}</Text>}
    </View>
  );
}

function InvocationList({ invocations }: { invocations: ModelApiInvocationView[] }) {
  return (
    <View style={styles.section} testID="model-api-invocations">
      <Text style={styles.heading}>调用列表</Text>
      {invocations.length === 0 ? (
        <Text style={styles.muted}>暂无调用记录</Text>
      ) : (
        invocations.map((invocation) => (
          <InvocationRow key={invocation.id} invocation={invocation} />
        ))
      )}
    </View>
  );
}

export function ModelApiScreen({ serverId }: { serverId: string }) {
  const { view, refresh } = useModelApi(serverId);
  const handleRefresh = useCallback(() => {
    void refresh();
  }, [refresh]);
  switch (view.kind) {
    case "unsupported":
      return (
        <Text style={styles.muted}>当前主机不支持模型 API 状态 (modelApi)，请升级 daemon。</Text>
      );
    case "offline":
      return <Text style={styles.muted}>主机未连接，请连接后重试。</Text>;
    case "disabled":
      return <Text style={styles.muted}>模型 API 未启用（缺少 PASEO_MODEL_API_* 配置）。</Text>;
    case "error":
      return (
        <View style={styles.section}>
          <Text accessibilityRole="alert" style={styles.text}>
            {view.message}
          </Text>
          <Button onPress={handleRefresh}>重试</Button>
        </View>
      );
    case "loading":
      return <Text style={styles.muted}>正在加载模型 API 状态…</Text>;
    case "ready":
      return (
        <View testID="model-api-screen" style={styles.section}>
          <View style={styles.row}>
            <Text style={styles.heading}>模型 API</Text>
            <Button variant="outline" onPress={handleRefresh}>
              刷新
            </Button>
          </View>
          {view.isRefreshing && <Text style={styles.muted}>正在刷新</Text>}
          <ConfigStatusView status={view.status} />
          <InvocationList invocations={view.invocations} />
        </View>
      );
  }
}
