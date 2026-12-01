import { useCallback, useRef } from "react";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import type { ProfileDefaultPreferencesService } from "./profile-default-store";
import { rememberProfileSelection } from "./profile-defaults";

export function usePickedProfileRecorder(
  serverId: string | null,
  updatePreferences: ProfileDefaultPreferencesService["update"],
) {
  const current = useRef({ serverId, updatePreferences });
  current.current = { serverId, updatePreferences };
  return useCallback((profile: AgentProfile) => {
    const input = current.current;
    if (!input.serverId) return;
    void input
      .updatePreferences((preferences) =>
        rememberProfileSelection(preferences, input.serverId!, profile.id, [profile]),
      )
      .catch((error) => console.warn("[useAgentProfilePicker] persist Profile ID failed", error));
  }, []);
}
