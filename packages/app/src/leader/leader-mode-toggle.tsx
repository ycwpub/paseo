import { useCallback, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { isLeaderModeEnabled, LEADER_MODE_LABEL } from "@getpaseo/protocol/agent-labels";
import { LEADER_PROMPT_INJECTED_METADATA_KEY } from "@getpaseo/protocol/leader";
import { Button } from "@/components/ui/button";
import { useHostFeature } from "@/runtime/host-features";
import { useSessionStore, type Agent } from "@/stores/session-store";

export function DraftLeaderModeToggle({
  serverId,
  enabled,
  disabled = false,
  onChange,
}: {
  serverId: string;
  enabled: boolean;
  disabled?: boolean;
  onChange: (enabled: boolean) => void;
}): ReactElement | null {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "leaderMode");
  const handlePress = useCallback(() => onChange(!enabled), [enabled, onChange]);
  if (!supported) return null;
  return (
    <Button
      variant={enabled ? "secondary" : "ghost"}
      size="sm"
      onPress={handlePress}
      disabled={disabled}
      testID="leader-mode-toggle"
      accessibilityLabel={enabled ? t("leader.modeEnabled") : t("leader.modeDisabled")}
    >
      {enabled ? t("leader.modeOn") : t("leader.modeOff")}
    </Button>
  );
}

function isExistingAgentBusy(agent: Agent): boolean {
  return (
    agent.archivedAt != null ||
    agent.status === "running" ||
    agent.status === "initializing" ||
    agent.turn.phase === "open"
  );
}

export function ExistingLeaderModeToggle({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement | null {
  const { t } = useTranslation();
  const supported = useHostFeature(serverId, "leaderMode");
  const agent = useSessionStore(
    (state) =>
      state.sessions[serverId]?.agents.get(agentId) ??
      state.sessions[serverId]?.agentDetails.get(agentId) ??
      null,
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const [pending, setPending] = useState(false);

  const enabled = agent ? isLeaderModeEnabled(agent.labels) : false;

  const handlePress = useCallback(() => {
    if (!client || !agent || pending) return;
    const next = !enabled;
    setPending(true);
    void (async () => {
      try {
        if (next) {
          await client.setAgentMetadata(agent.id, {
            [LEADER_PROMPT_INJECTED_METADATA_KEY]: false,
          });
        }
        await client.updateAgent(agent.id, {
          labels: { [LEADER_MODE_LABEL]: next ? "true" : "false" },
        });
      } catch (error) {
        console.error("[LeaderModeToggle] Failed to update leader mode:", error);
      } finally {
        setPending(false);
      }
    })();
  }, [agent, client, enabled, pending]);

  if (!supported || !agent) return null;
  const busy = isExistingAgentBusy(agent);
  return (
    <Button
      variant={enabled ? "secondary" : "ghost"}
      size="sm"
      onPress={handlePress}
      disabled={pending || (!enabled && busy)}
      testID="leader-mode-toggle"
      accessibilityLabel={enabled ? t("leader.modeEnabled") : t("leader.modeDisabled")}
    >
      {enabled ? t("leader.modeOn") : t("leader.modeOff")}
    </Button>
  );
}
