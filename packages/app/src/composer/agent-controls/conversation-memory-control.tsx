import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { BrainCircuit } from "lucide-react-native";
import { withUnistyles } from "react-native-unistyles";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useHostFeature } from "@/runtime/host-features";
import { MemoryPolicyEditor } from "@/memory/policy-editor";
import type { Theme } from "@/styles/theme";

const ThemedBrainCircuit = withUnistyles(BrainCircuit);
const brainIconMapping = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});

export function ConversationMemoryControl({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}) {
  const { t } = useTranslation();
  const isSupported = useHostFeature(serverId, "memoryPolicies");
  const [visible, setVisible] = useState(false);
  const open = useCallback(() => setVisible(true), []);
  const close = useCallback(() => setVisible(false), []);
  const target = useMemo(() => ({ type: "conversation" as const, id: agentId }), [agentId]);
  const header = useMemo<SheetHeader>(() => ({ title: t("agentControls.memory.title") }), [t]);
  const copy = useMemo(
    () => ({
      enabledTitle: t("agentControls.memory.enabledTitle"),
      enabledHint: t("agentControls.memory.enabledHint"),
      instructionsTitle: t("agentControls.memory.instructionsTitle"),
      instructionsHint: t("agentControls.memory.instructionsHint"),
      instructionsPlaceholder: t("agentControls.memory.instructionsPlaceholder"),
      save: t("agentControls.memory.save"),
      saving: t("agentControls.memory.saving"),
      saved: t("agentControls.memory.saved"),
      saveError: t("agentControls.memory.saveError"),
    }),
    [t],
  );
  if (!isSupported) return null;

  return (
    <>
      <ToolbarButton
        onPress={open}
        label={t("agentControls.memory.open")}
        tooltipSide="top"
        testID="conversation-memory-control"
      >
        <ThemedBrainCircuit size={16} uniProps={brainIconMapping} />
      </ToolbarButton>
      <AdaptiveModalSheet
        header={header}
        visible={visible}
        onClose={close}
        testID="conversation-memory-sheet"
      >
        <MemoryPolicyEditor
          serverId={serverId}
          target={target}
          copy={copy}
          testID="conversation-memory-policy"
        />
      </AdaptiveModalSheet>
    </>
  );
}
