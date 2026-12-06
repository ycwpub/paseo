import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { useShallow } from "zustand/react/shallow";
import { AgentStreamView, type AgentStreamViewProps } from "@/agent-stream/view";
import { useAgentStreamTail } from "@/agent-stream/use-agent-stream-tail";
import { Button } from "@/components/ui/button";
import { LoadingState } from "@/components/ui/loading-state";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import type { AgentScreenAgent } from "@/hooks/use-agent-screen-state-machine";
import {
  selectAgentTimelineState,
  useSessionStore,
  type AgentTimelineState,
} from "@/stores/session-store";
import type { ViewedTimelineStatus, ViewedTimelineUiBridge } from "@/timeline/viewed-timeline-sync";
import type { StreamItem } from "@/types/stream";

const EMPTY_ITEMS: StreamItem[] = [];
const EMPTY_PERMISSIONS: AgentStreamViewProps["pendingPermissions"] = new Map();
const EMPTY_SUBMISSIONS: AgentStreamViewProps["pendingMessageSubmissions"] = [];
const INACTIVE_TURN: AgentStreamViewProps["turnPresentation"] = {
  isActive: false,
  isCancelling: false,
  startedAt: null,
  turnId: null,
};

export function buildArchivedHistoryStreamProps(input: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  agent: AgentScreenAgent | null;
  timeline: AgentTimelineState;
  timelineStatus: ViewedTimelineStatus;
}): AgentStreamViewProps | null {
  const { agent, timeline } = input;
  if (
    !agent ||
    agent.id !== input.agentId ||
    agent.serverId !== input.serverId ||
    agent.workspaceId !== input.workspaceId
  ) {
    return null;
  }
  return {
    agentId: input.agentId,
    serverId: input.serverId,
    // Do not pass workspace actions or rewind capabilities through to message rows.
    context: {
      id: agent.id,
      serverId: input.serverId,
      cwd: agent.cwd,
      provider: agent.provider,
      status: "closed",
    },
    streamItems: timeline.status === "cold" ? EMPTY_ITEMS : timeline.items,
    pendingPermissions: EMPTY_PERMISSIONS,
    pendingMessageSubmissions: EMPTY_SUBMISSIONS,
    turnPresentation: INACTIVE_TURN,
    readOnly: true,
    isAuthoritativeHistoryReady: timeline.status === "synced",
    isInitialHistoryLoading: timeline.status === "cold" && input.timelineStatus !== "error",
    revealInitialHistory: timeline.status !== "cold",
  };
}

export function retainArchivedHistoryVisibility(
  sync: ViewedTimelineUiBridge | null,
  sourceId: string,
  agentId: string,
  focused: boolean,
): () => void {
  sync?.replaceVisibleAgentIds(sourceId, focused ? [agentId] : []);
  return () => sync?.replaceVisibleAgentIds(sourceId, []);
}

export function ArchivedHistoryFocusScope({
  focused,
  children,
}: {
  focused: boolean;
  children: ReactNode;
}) {
  const focus = useMemo(
    () => createPaneFocusContextValue({ isWorkspaceFocused: focused, isPaneFocused: focused }),
    [focused],
  );
  return <PaneFocusProvider value={focus}>{children}</PaneFocusProvider>;
}

export function ArchivedWorkspaceHistory({
  serverId,
  workspaceId,
  agentId,
  isRouteFocused,
}: {
  serverId: string;
  workspaceId: string;
  agentId: string;
  isRouteFocused: boolean;
}) {
  const { t } = useTranslation();
  const sourceId = useId();
  const sync = useSessionStore((state) => state.sessions[serverId]?.viewedTimelineSync ?? null);
  const agent = useSessionStore(
    (state) =>
      state.sessions[serverId]?.agents.get(agentId) ??
      state.sessions[serverId]?.agentDetails.get(agentId) ??
      null,
  );
  const timeline = useSessionStore(
    useShallow((state) => selectAgentTimelineState(state.sessions[serverId], agentId)),
  );
  // Timeline row updates can be coalesced independently of the replica's status.
  const streamItems = useAgentStreamTail(serverId, agentId);
  const subscribe = useCallback(
    (listener: () => void) => sync?.subscribe(listener) ?? (() => {}),
    [sync],
  );
  const readStatus = useCallback(
    () => sync?.getAgentTimelineStatus(agentId) ?? "checking",
    [sync, agentId],
  );
  const retry = useCallback(() => sync?.retryVisibleAgentTimeline(agentId), [sync, agentId]);
  const status = useSyncExternalStore(subscribe, readStatus, readStatus);
  useEffect(
    () => retainArchivedHistoryVisibility(sync, sourceId, agentId, isRouteFocused),
    [sync, sourceId, agentId, isRouteFocused],
  );
  const props = buildArchivedHistoryStreamProps({
    serverId,
    workspaceId,
    agentId,
    agent,
    timeline,
    timelineStatus: status,
  });
  return (
    <View style={styles.root} testID="archived-workspace-history">
      {status === "error" ? (
        <View style={styles.errorState} testID="archived-workspace-history-error">
          <Text style={styles.error}>{sync?.getAgentTimelineError(agentId)}</Text>
          <Button onPress={retry} variant="outline">
            {t("common.actions.retry")}
          </Button>
        </View>
      ) : null}
      {props ? (
        <ArchivedHistoryFocusScope focused={isRouteFocused}>
          <AgentStreamView
            key={`${serverId}:${agentId}`}
            {...props}
            streamItems={streamItems ?? props.streamItems}
          />
        </ArchivedHistoryFocusScope>
      ) : null}
      {!props && status !== "error" ? <LoadingState /> : null}
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  root: { flex: 1, minHeight: 0 },
  errorState: {
    alignItems: "center",
    gap: theme.spacing[2],
    padding: theme.spacing[3],
  },
  error: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
  },
}));
