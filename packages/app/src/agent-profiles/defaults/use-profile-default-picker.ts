import { useCallback, useMemo, useRef } from "react";
import {
  useAgentProfilePicker as useOriginalAgentProfilePicker,
  useApplyMaterializedProfile,
  type UseAgentProfilePickerInput,
} from "../internal/use-agent-profile-picker";
import {
  materializeAgentProfile,
  reconcileMaterializedProfileMode,
} from "../internal/materialize-profile";
import { useAgentProfiles } from "../internal/use-agent-profiles";
import {
  isModelScenarioPickerRowId,
  modelScenarioIdFromPickerRowId,
  resolveModelScenarioToPickerProfile,
  useComposerModelScenarioPicker,
} from "@/model-scenarios/composer-model-scenario-picker";
import { useProfileDefaultPreferences } from "./profile-default-store";
import { usePickedProfileRecorder } from "./use-picked-profile-recorder";

export function useAgentProfilePicker(input: UseAgentProfilePickerInput) {
  const picker = useOriginalAgentProfilePicker(input);
  const { profiles } = useAgentProfiles(input.serverId);
  const scenarioPicker = useComposerModelScenarioPicker({
    serverId: input.serverId,
    availableProviders: input.availableProviders,
  });
  const applyMaterializedProfile = useApplyMaterializedProfile({
    serverId: input.serverId,
    target: input.target,
  });
  const { updatePreferences } = useProfileDefaultPreferences();
  const record = usePickedProfileRecorder(input.serverId, updatePreferences);
  const current = useRef({
    picker,
    profiles,
    target: input.target,
    scenarios: scenarioPicker.scenarios,
    applyMaterializedProfile,
    record,
  });
  current.current = {
    picker,
    profiles,
    target: input.target,
    scenarios: scenarioPicker.scenarios,
    applyMaterializedProfile,
    record,
  };
  const applyProfile = useCallback((id: string) => {
    const {
      picker: activePicker,
      profiles: currentProfiles,
      target,
      scenarios,
      applyMaterializedProfile: applyResolved,
      record: recordPicked,
    } = current.current;
    if (isModelScenarioPickerRowId(id)) {
      const resolved = resolveModelScenarioToPickerProfile(
        modelScenarioIdFromPickerRowId(id),
        scenarios,
      );
      if (resolved) applyResolved(resolved);
      return;
    }
    const profile = currentProfiles?.find((entry) => entry.id === id);
    if (!profile || !activePicker?.rows.some((row) => row.id === id)) return;
    if (
      target.kind === "agent" &&
      !reconcileMaterializedProfileMode(materializeAgentProfile(profile), target.availableModeIds)
    )
      return;
    activePicker.applyProfile(id);
    recordPicked(profile);
  }, []);
  const rows = useMemo(
    () => [...(picker?.rows ?? []), ...scenarioPicker.rows],
    [picker?.rows, scenarioPicker.rows],
  );
  return useMemo(() => {
    if (!picker && scenarioPicker.rows.length === 0) return null;
    return { rows, applyProfile, target: input.target.kind };
  }, [applyProfile, input.target.kind, picker, rows, scenarioPicker.rows.length]);
}
