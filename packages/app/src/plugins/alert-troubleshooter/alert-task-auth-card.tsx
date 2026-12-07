import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { AlertTaskAuthBinding, AlertTaskAuthInspection } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { AlertTaskBusinessProgressCard } from "./alert-task-business-progress";
import {
  AlertTaskInspectionController,
  type AlertTaskInspectionClient,
  taskBindingDetails,
} from "./alert-task-auth-card-model";

function BindingDetails({ title, binding }: { title: string; binding: AlertTaskAuthBinding }) {
  return (
    <View style={styles.section}>
      <Text style={styles.title}>{title}</Text>
      {taskBindingDetails(binding).map(([label, value]) => (
        <Text key={label} selectable style={styles.meta}>
          {label}：{value}
        </Text>
      ))}
    </View>
  );
}

function InspectionDetails({ inspection }: { inspection: AlertTaskAuthInspection }) {
  return (
    <View style={styles.section}>
      <View style={styles.bindings}>
        <BindingDetails title="原任务接入" binding={inspection.original} />
        <BindingDetails title="当前配置接入" binding={inspection.current} />
        {inspection.actual ? (
          <BindingDetails title="CLI 实际身份" binding={inspection.actual} />
        ) : null}
      </View>
      <Text selectable style={styles.meta}>
        当前任务有效修订：{inspection.effectiveCredentialRevision ?? "未知"}
      </Text>
      <Text selectable style={styles.meta}>
        原始资源：{inspection.originalResources?.attributionRecordRoot?.url ?? "未知"}
      </Text>
      <Text style={styles.meta}>
        宿主个人 OAuth：{inspection.hostPersonalOAuth.status}（不代表任务 CLI 可用）
      </Text>
      {inspection.mismatches.length ? (
        <Text selectable style={styles.error}>
          身份不一致：{inspection.mismatches.join("、")}
        </Text>
      ) : null}
      {(["identity", "resource", "scope", "network"] as const).map((key) => (
        <Text key={key} selectable style={styles.meta}>
          {{ identity: "身份", resource: "原始资源只读", scope: "权限范围", network: "网络" }[key]}
          ：{inspection[key].status} / {inspection[key].code}
        </Text>
      ))}
      {inspection.checkedAt ? (
        <Text style={styles.meta}>校验时间：{inspection.checkedAt}</Text>
      ) : null}
      <Text style={styles.meta}>
        只读通过不代表有写入、发布或发送消息权限；未知身份不会切换接入。
      </Text>
    </View>
  );
}

export function AlertTaskAuthCard({
  client,
  serverId,
  pluginId,
  appId,
  projectId,
  taskId,
}: {
  client: AlertTaskInspectionClient;
  serverId: string;
  pluginId: string;
  appId: string;
  projectId: string;
  taskId: string;
}) {
  const controller = useMemo(
    () => new AlertTaskInspectionController({ pluginId, appId, projectId, taskId }, client),
    [client, pluginId, appId, projectId, taskId],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useEffect(() => {
    void controller.inspect(false);
    return () => controller.invalidate();
  }, [controller]);
  const validate = useCallback(() => {
    void controller.inspect(true);
  }, [controller]);
  return (
    <View style={styles.card} testID="alert-task-auth-card">
      <View style={styles.bindings}>
        <Text style={styles.title}>任务接入与授权</Text>
        <Button
          size="sm"
          variant="outline"
          onPress={validate}
          loading={state.loading}
          disabled={state.loading}
        >
          校验当前任务接入
        </Button>
      </View>
      {state.inspection ? <InspectionDetails inspection={state.inspection} /> : null}
      {!state.loading ? (
        <AlertTaskBusinessProgressCard
          progress={state.inspection?.businessProgress}
          serverId={serverId}
        />
      ) : null}
      {state.error ? <Text style={styles.error}>{state.error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  card: {
    gap: theme.spacing[3],
    padding: theme.spacing[3],
    backgroundColor: theme.colors.surface2,
    borderRadius: theme.borderRadius.md,
  },
  section: { gap: theme.spacing[1] },
  bindings: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: theme.spacing[4],
    alignItems: "flex-start",
  },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  error: { color: theme.colors.destructive, fontSize: theme.fontSize.sm },
}));
