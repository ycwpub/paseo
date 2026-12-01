import { useCallback, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { Combobox } from "@/components/ui/combobox";
import { Button } from "@/components/ui/button";
import type { DraftAgentControlsProps } from "@/composer/agent-controls";
import { useAgentProfilePicker } from "../internal/use-agent-profile-picker";
import { useAgentProfiles } from "../internal/use-agent-profiles";
import { useProfileDefaultPreferences } from "./profile-default-store";
import { usePickedProfileRecorder } from "./use-picked-profile-recorder";
import { resolveProfileDefault } from "./profile-defaults";

export function ProfileDefaultComposerControl({
  serverId,
  controls,
}: {
  serverId: string;
  controls: DraftAgentControlsProps;
}) {
  const { t } = useTranslation();
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const handleOpen = useCallback(() => setOpen(true), []);
  const { profiles } = useAgentProfiles(serverId);
  const { preferences, updatePreferences } = useProfileDefaultPreferences();
  const record = usePickedProfileRecorder(serverId, updatePreferences);
  const availableProviders = useMemo(
    () => controls.modelSelectorProviders.map((entry) => entry.id),
    [controls.modelSelectorProviders],
  );
  const target = useMemo(
    () => ({ kind: "draft" as const, controls: { applyProfile: controls.onApplyAgentProfile } }),
    [controls.onApplyAgentProfile],
  );
  const picker = useAgentProfilePicker({ serverId, availableProviders, target });
  const [picked, setPicked] = useState<{ serverId: string; id: string } | null>(null);
  const defaultProfile = resolveProfileDefault(
    preferences,
    serverId,
    profiles ?? [],
    availableProviders,
  );
  const selected = picked?.serverId === serverId ? picked.id : (defaultProfile?.id ?? "");
  const options = useMemo(
    () =>
      picker?.rows.map((row) => ({ id: row.id, label: row.name, description: row.summary })) ?? [],
    [picker?.rows],
  );
  const onSelect = useCallback(
    (id: string) => {
      const profile = profiles?.find((entry) => entry.id === id);
      if (!profile || !picker?.rows.some((row) => row.id === id)) return;
      picker.applyProfile(id);
      record(profile);
      setPicked({ serverId, id });
    },
    [picker, profiles, record, serverId],
  );
  if (!picker || picker.rows.length === 0) return null;
  return (
    <View ref={anchorRef}>
      <Button
        variant="ghost"
        size="sm"
        onPress={handleOpen}
        disabled={controls.disabled || controls.isAllModelsLoading}
        testID="composer-profile-default"
      >
        {options.find((option) => option.id === selected)?.label ?? t("profileDefault.choose")}
      </Button>
      <Combobox
        anchorRef={anchorRef}
        options={options}
        value={selected}
        onSelect={onSelect}
        title={t("profileDefault.title")}
        searchable
        open={open}
        onOpenChange={setOpen}
      />
    </View>
  );
}
