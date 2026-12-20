import { useCallback, useMemo, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { AgentAddress } from "@getpaseo/protocol/addresses";
import type { LeaderTask, LeaderTaskStatus } from "@getpaseo/protocol/leader";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { ComposerTrackPill, ComposerTrackRow } from "@/composer/tracks";
import { PermissionRequestCard } from "@/components/permission-request-card";
import { useSessionStore, type Agent } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import type { Theme } from "@/styles/theme";
import {
  buildLeaderTasksPillPresentation,
  deriveLeaderTaskStatus,
  latestLeaderInstruction,
  sortLeaderTasks,
} from "./presentation";

const ThemedChevronRight = withUnistyles(ChevronRight);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export interface LeaderTasksTrackProps {
  serverId: string;
  tasks: readonly LeaderTask[];
  onOpenSubagent: (address: AgentAddress) => void;
}

export function LeaderTasksTrack({
  serverId,
  tasks,
  onOpenSubagent,
}: LeaderTasksTrackProps): ReactElement | null {
  const { t } = useTranslation();
  const agents = useSessionStore((state) => state.sessions[serverId]?.agents);
  const pendingPermissions = useSessionStore(
    (state) => state.sessions[serverId]?.pendingPermissions,
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);

  const permissionsByAgent = useMemo(() => {
    const map = new Map<string, PendingPermission[]>();
    for (const permission of pendingPermissions?.values() ?? []) {
      const entries = map.get(permission.agentId) ?? [];
      entries.push(permission);
      map.set(permission.agentId, entries);
    }
    return map;
  }, [pendingPermissions]);

  const pill = useMemo(() => buildLeaderTasksPillPresentation(t, tasks), [t, tasks]);
  const sortedTasks = useMemo(() => sortLeaderTasks(tasks), [tasks]);

  if (tasks.length === 0) return null;

  return (
    <ComposerTrackPill
      segments={pill.segments}
      accessibilityLabel={pill.accessibilityLabel}
      panelTitle={t("leader.title")}
      testID="leader-tasks-track-header"
    >
      <View style={styles.panel}>
        {sortedTasks.map((task) => (
          <LeaderTaskRow
            key={task.id}
            task={task}
            child={agents?.get(task.agentId)}
            permissions={permissionsByAgent.get(task.agentId) ?? []}
            client={client}
            serverId={serverId}
            onOpenSubagent={onOpenSubagent}
          />
        ))}
      </View>
    </ComposerTrackPill>
  );
}

function LeaderTaskRow({
  task,
  child,
  permissions,
  client,
  serverId,
  onOpenSubagent,
}: {
  task: LeaderTask;
  child: Agent | undefined;
  permissions: PendingPermission[];
  client: DaemonClient | null;
  serverId: string;
  onOpenSubagent: LeaderTasksTrackProps["onOpenSubagent"];
}): ReactElement {
  const { t } = useTranslation();
  const status = deriveLeaderTaskStatus(task, permissions.length, child?.status);
  const instruction = latestLeaderInstruction(task);
  const title =
    child?.title?.trim() || t("leader.subagentFallback", { id: task.agentId.slice(0, 8) });
  const handleOpen = useCallback(() => {
    onOpenSubagent({ serverId, agentId: task.agentId });
  }, [onOpenSubagent, serverId, task.agentId]);

  return (
    <View style={styles.taskRow} testID={`leader-task-${task.id}`}>
      <ComposerTrackRow
        accessibilityLabel={t("leader.openSubagent", { title })}
        onPress={handleOpen}
        testID={`leader-task-open-${task.id}`}
      >
        <View style={styles.taskMain}>
          <View style={styles.taskCopy}>
            <View style={styles.taskTitleRow}>
              <Text style={styles.taskTitle} numberOfLines={1}>
                {title}
              </Text>
              <Text style={statusStyle(status)} testID={`leader-task-status-${task.id}`}>
                {statusLabel(t, status)}
              </Text>
            </View>
            {instruction ? (
              <Text style={styles.instruction} numberOfLines={2}>
                {instruction}
              </Text>
            ) : null}
            {task.instructions.length > 1 ? (
              <Text style={styles.meta}>
                {t("leader.followUpCount", { count: task.instructions.length - 1 })}
              </Text>
            ) : null}
            {task.result ? (
              <Text
                style={styles.result}
                numberOfLines={4}
                testID={`leader-task-result-${task.id}`}
              >
                {task.result}
              </Text>
            ) : null}
            {task.error ? (
              <Text style={styles.error} numberOfLines={3} testID={`leader-task-error-${task.id}`}>
                {task.error}
              </Text>
            ) : null}
          </View>
          <ThemedChevronRight size={14} uniProps={mutedIconMapping} />
        </View>
      </ComposerTrackRow>
      {permissions.map((permission) => (
        <PermissionRequestCard key={permission.key} permission={permission} client={client} />
      ))}
    </View>
  );
}

function statusLabel(t: ReturnType<typeof useTranslation>["t"], status: LeaderTaskStatus): string {
  switch (status) {
    case "running":
      return t("leader.statusRunning");
    case "waiting_input":
      return t("leader.statusWaitingInput");
    case "completed":
      return t("leader.statusCompleted");
    case "failed":
      return t("leader.statusFailed");
  }
}

function statusStyle(status: LeaderTaskStatus) {
  switch (status) {
    case "running":
      return styles.statusRunning;
    case "waiting_input":
      return styles.statusWaitingInput;
    case "completed":
      return styles.statusCompleted;
    case "failed":
      return styles.statusFailed;
  }
}

const styles = StyleSheet.create((theme) => ({
  panel: {
    paddingVertical: theme.spacing[1],
    gap: theme.spacing[1],
  },
  taskRow: {
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    paddingBottom: theme.spacing[2],
  },
  taskMain: {
    flex: 1,
    minWidth: 0,
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
  },
  taskCopy: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  taskTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  taskTitle: {
    flex: 1,
    minWidth: 0,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  instruction: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  meta: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
  },
  result: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
  statusRunning: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  statusWaitingInput: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
  },
  statusCompleted: {
    color: theme.colors.success,
    fontSize: theme.fontSize.sm,
  },
  statusFailed: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.sm,
  },
}));
