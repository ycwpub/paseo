import { useCallback, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import {
  AgentControls,
  DraftAgentControls,
  type DraftAgentControlsProps,
} from "@/composer/agent-controls";
import { resolveAgentControlsMode } from "@/composer/agent-controls/mode";
import { AssistantSelector } from "@/composer/assistant-selector/assistant-selector";
import { useAssistantTeamSelection } from "@/composer/assistant-selector/use-assistant-team-selection";
import { DraftLeaderModeToggle, ExistingLeaderModeToggle } from "@/leader/leader-mode-toggle";
import type { Theme } from "@/styles/theme";
import { ProfileDefaultComposerControl } from "@/agent-profiles/defaults/profile-default-composer-control";

export interface ComposerAgentIdentityControlsProps {
  agentControls: DraftAgentControlsProps | undefined;
  agentId: string;
  serverId: string;
  focusInput: () => void;
  isCompactLayout: boolean;
  showToolbar?: boolean;
  assistantId?: string | null;
  onAssistantSelect?: (id: string | null) => void;
  teamId?: string | null;
  onTeamSelect?: (teamId: string | null, leaderAssistantId: string | null) => void;
  leaderMode?: boolean;
  onLeaderModeChange?: (enabled: boolean) => void;
}

export function ComposerAgentIdentityControls({
  agentControls,
  agentId,
  serverId,
  focusInput,
  isCompactLayout,
  showToolbar = true,
  assistantId,
  onAssistantSelect,
  teamId,
  onTeamSelect,
  leaderMode = false,
  onLeaderModeChange,
}: ComposerAgentIdentityControlsProps): ReactElement {
  const localSelection = useAssistantTeamSelection({
    selectionKey: `${serverId}:${agentId}`,
    initialAssistantId: assistantId,
    initialTeamId: teamId,
  });
  const effectiveAssistantId = onAssistantSelect
    ? (assistantId ?? null)
    : localSelection.assistantId;
  const effectiveTeamId = onTeamSelect ? (teamId ?? null) : localSelection.teamId;
  const handleAssistantSelect = onAssistantSelect ?? localSelection.setAssistantId;
  const baseHandleTeamSelect = onTeamSelect ?? localSelection.setTeamId;
  const handleTeamSelect = useCallback(
    (nextTeamId: string | null, leaderAssistantId: string | null) => {
      if (nextTeamId) onLeaderModeChange?.(false);
      baseHandleTeamSelect(nextTeamId, leaderAssistantId);
    },
    [baseHandleTeamSelect, onLeaderModeChange],
  );
  const handleDraftLeaderModeChange = useCallback(
    (enabled: boolean) => {
      if (enabled) handleTeamSelect(null, null);
      onLeaderModeChange?.(enabled);
    },
    [handleTeamSelect, onLeaderModeChange],
  );
  const controls =
    resolveAgentControlsMode(agentControls) === "draft" && agentControls ? (
      <DraftAgentControls
        {...agentControls}
        serverId={serverId}
        draftId={agentId}
        isCompactLayout={isCompactLayout}
        showToolbar={showToolbar}
      />
    ) : (
      <AgentControls
        agentId={agentId}
        serverId={serverId}
        onDropdownClose={focusInput}
        isCompactLayout={isCompactLayout}
        showToolbar={showToolbar}
      />
    );

  if (!showToolbar) return controls;

  return (
    <View style={[styles.root, isCompactLayout && styles.compactRoot]}>
      <View style={isCompactLayout ? styles.compactAgentControls : undefined}>{controls}</View>
      {agentControls ? (
        <ProfileDefaultComposerControl serverId={serverId} controls={agentControls} />
      ) : null}
      <AssistantSelector
        serverId={serverId}
        selectedAssistantId={effectiveAssistantId}
        selectedTeamId={effectiveTeamId}
        onSelect={handleAssistantSelect}
        onSelectTeam={handleTeamSelect}
        fullWidth={isCompactLayout}
      />
      {onLeaderModeChange ? (
        <DraftLeaderModeToggle
          serverId={serverId}
          enabled={leaderMode}
          disabled={Boolean(agentControls?.disabled)}
          onChange={handleDraftLeaderModeChange}
        />
      ) : (
        <ExistingLeaderModeToggle serverId={serverId} agentId={agentId} />
      )}
    </View>
  );
}

const styles = StyleSheet.create((theme: Theme) => ({
  root: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 1,
  },
  compactRoot: {
    width: "100%",
    minWidth: 0,
    flexDirection: "column",
    alignItems: "stretch",
    gap: theme.spacing[1],
  },
  compactAgentControls: {
    width: "100%",
    minWidth: 0,
  },
}));
