import { Text, View } from "react-native";
import { useCallback } from "react";
import { StyleSheet } from "react-native-unistyles";
import type { AlertTaskBusinessProgress } from "@getpaseo/protocol/messages";
import { Button } from "@/components/ui/button";
import { openExternalUrl } from "@/utils/open-external-url";
import { businessProgressModel } from "./alert-task-business-progress-model";
import {
  createWorkspaceFileTabTarget,
  normalizeWorkspaceFileLocation,
} from "@/workspace/file-open";
import { FOCUSED_PANE_PLACEMENT } from "@/stores/workspace-layout-store";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { usePluginAppPanelStore } from "@/plugins/sidebar-panel/selection-store";

function EvidenceButton({
  evidence,
  serverId,
}: {
  evidence: AlertTaskBusinessProgress["phases"][number]["evidence"][number];
  serverId: string;
}) {
  const open = useCallback(() => {
    if ("url" in evidence) {
      void openExternalUrl(evidence.url);
      return;
    }
    const location = normalizeWorkspaceFileLocation({ path: evidence.relativePath });
    if (!location) return;
    usePluginAppPanelStore.getState().close();
    navigateToWorkspace({
      serverId,
      workspaceId: evidence.workspaceId,
      target: createWorkspaceFileTabTarget(location),
      placement: FOCUSED_PANE_PLACEMENT,
    });
  }, [evidence, serverId]);
  return (
    <Button size="sm" variant="outline" onPress={open}>
      {"url" in evidence ? "查看已记录的发布文档" : "查看原 Workspace 的阶段凭据"}
    </Button>
  );
}

export function AlertTaskBusinessProgressCard({
  progress,
  serverId,
}: {
  progress?: AlertTaskBusinessProgress;
  serverId: string;
}) {
  const model = businessProgressModel(progress);
  return (
    <View style={styles.card} testID="alert-task-business-progress">
      <Text style={styles.title}>原任务业务进度（只读）</Text>
      <Text style={styles.meta}>任务执行状态：{model.task}</Text>
      <Text style={styles.meta} testID="alert-task-agent-state">
        原排查 Agent：{model.agent}
      </Text>
      {model.phases.map((phase) => (
        <View
          key={phase.phase}
          style={styles.phase}
          testID={`alert-task-business-phase-${phase.phase}`}
        >
          <Text style={styles.title}>
            {phase.label}：{phase.statusLabel}
          </Text>
          <Text style={styles.meta}>{phase.reason}</Text>
          {phase.evidence.map((evidence) => (
            <EvidenceButton
              key={
                "url" in evidence
                  ? evidence.url
                  : `${evidence.workspaceId}:${evidence.relativePath}`
              }
              evidence={evidence}
              serverId={serverId}
            />
          ))}
        </View>
      ))}
      <Text style={styles.meta} testID="alert-task-business-blocker">
        当前阻塞：{model.blocker}
      </Text>
      <Text style={styles.meta} testID="alert-task-business-next-action">
        下一步：{model.action}
      </Text>
      <Text style={styles.meta}>
        Agent 已结束不代表业务闭环完成；这里不会执行发布、关闭或通知。
      </Text>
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
  phase: { gap: theme.spacing[1] },
  title: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
  },
  meta: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
