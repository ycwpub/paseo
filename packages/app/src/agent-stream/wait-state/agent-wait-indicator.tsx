import React, { useEffect, useState } from "react";
import { Text } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useSessionStore } from "@/stores/session-store";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useRetainedPanelActive } from "@/components/retained-panel";
import { visibleAgentWaitState, visibleAgentRunLiveness } from "./visible-wait-state";

function useCurrentAgentWait(serverId: string, agentId: string) {
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentWaitState === true,
  );
  const agent = useSessionStore((state) => state.sessions[serverId]?.agents.get(agentId));
  const livenessSupported = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.runLiveness === true,
  );
  const wait =
    connected && supported ? visibleAgentWaitState(agent?.status, agent?.waitState) : null;
  const liveness =
    connected && livenessSupported
      ? visibleAgentRunLiveness(agent?.status, agent?.runLiveness)
      : null;
  return { wait, status: agent?.status, liveness, livenessSupported };
}

export function usePendingAgentStartWait(source?: { serverId: string; agentId: string }) {
  const { wait, status } = useCurrentAgentWait(source?.serverId ?? "", source?.agentId ?? "");
  return (status === "idle" || status === "error" || status === "initializing") && wait !== null;
}

export function AgentWaitIndicator({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const active = useRetainedPanelActive();
  const { wait, liveness, livenessSupported } = useCurrentAgentWait(serverId, agentId);
  const [, tick] = useState(0);
  useEffect(() => {
    if (!active || !wait) return;
    const timer = setInterval(() => tick((value) => value + 1), 1000);
    return () => clearInterval(timer);
  }, [active, wait]);
  if (!wait) return null;
  const lockWait = wait.lockWait;
  const since = lockWait ? lockWait.since : wait.since;
  const elapsed = Math.max(0, Math.floor((Date.now() - Date.parse(since)) / 1000));
  if (!Number.isFinite(elapsed)) return null;
  const duration = elapsed < 60 ? `${elapsed}s` : `${Math.floor(elapsed / 60)}m ${elapsed % 60}s`;
  const reason = t(`conversation.wait.${wait.reason}`);
  const subtypeLabels = {
    startup: "Provider startup",
    preparation: "Preparing run",
    admission: "Admission check",
    capacity: "Provider capacity",
    limit: "Provider limit",
  };
  const subtype =
    livenessSupported && wait.reason === "provider" && wait.subtype
      ? t(`conversation.wait.subtype.${wait.subtype}`, {
          defaultValue: subtypeLabels[wait.subtype],
        })
      : null;
  const stalled = liveness?.stalled && wait.reason !== "permission" && wait.reason !== "question";
  return (
    <Text style={styles.reason} testID="agent-wait-reason" accessibilityLiveRegion="polite">
      {lockWait ? t("conversation.wait.modelLock") : (subtype ?? reason)}
      {wait.detail ? `: ${wait.detail}` : ""} · {duration}
      {stalled ? ` · ${t("conversation.wait.stalled", { defaultValue: "No new progress" })}` : ""}
    </Text>
  );
}

const styles = StyleSheet.create((theme) => ({
  reason: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontVariant: ["tabular-nums"],
    flexShrink: 1,
  },
}));
