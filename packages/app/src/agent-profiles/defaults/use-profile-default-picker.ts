import { useCallback, useMemo, useRef } from "react";
import {
  useAgentProfilePicker as useOriginalAgentProfilePicker,
  type UseAgentProfilePickerInput,
} from "../internal/use-agent-profile-picker";
import {
  materializeAgentProfile,
  reconcileMaterializedProfileMode,
} from "../internal/materialize-profile";
import { useAgentProfiles } from "../internal/use-agent-profiles";
import { useProfileDefaultPreferences } from "./profile-default-store";
import { usePickedProfileRecorder } from "./use-picked-profile-recorder";

export function useAgentProfilePicker(input: UseAgentProfilePickerInput) {
  const picker = useOriginalAgentProfilePicker(input);
  const { profiles } = useAgentProfiles(input.serverId);
  const { updatePreferences } = useProfileDefaultPreferences();
  const record = usePickedProfileRecorder(input.serverId, updatePreferences);
  const current = useRef({ picker, profiles, target: input.target });
  current.current = { picker, profiles, target: input.target };
  const applyProfile = useCallback(
    (id: string) => {
      const { picker: activePicker, profiles: currentProfiles, target } = current.current;
      const profile = currentProfiles?.find((entry) => entry.id === id);
      if (!profile || !activePicker?.rows.some((row) => row.id === id)) return;
      if (
        target.kind === "agent" &&
        !reconcileMaterializedProfileMode(materializeAgentProfile(profile), target.availableModeIds)
      )
        return;
      activePicker.applyProfile(id);
      record(profile);
    },
    [record],
  );
  return useMemo(() => (picker ? { ...picker, applyProfile } : null), [applyProfile, picker]);
}
