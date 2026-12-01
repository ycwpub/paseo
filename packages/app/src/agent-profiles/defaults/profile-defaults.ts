import type { AgentProfile } from "@getpaseo/protocol/messages";
import type {
  ProfileDefaultPreferences,
  ProfileDefaultPreference,
} from "./profile-default-preferences";

export function resolveProfileDefault(
  preferences: ProfileDefaultPreferences,
  serverId: string,
  profiles: readonly AgentProfile[],
  availableProviders: readonly string[],
): AgentProfile | null {
  const preference = preferences.profileDefaultsByServer?.[serverId];
  if (!preference) return null;
  const applicable = profiles.filter((profile) => availableProviders.includes(profile.provider));
  const id = preference.mode === "fixed" ? preference.fixedProfileId : preference.lastProfileId;
  return applicable.find((profile) => profile.id === id) ?? applicable[0] ?? null;
}
export function rememberProfileSelection(
  preferences: ProfileDefaultPreferences,
  serverId: string,
  profileId: string,
  profiles: readonly AgentProfile[],
): ProfileDefaultPreferences {
  if (!serverId || !profiles.some((profile) => profile.id === profileId)) return preferences;
  const current = preferences.profileDefaultsByServer?.[serverId] ?? {
    mode: "remember-last" as const,
  };
  return {
    ...preferences,
    profileDefaultsByServer: {
      ...preferences.profileDefaultsByServer,
      [serverId]: { ...current, lastProfileId: profileId },
    },
  };
}
export function setProfileDefault(
  preferences: ProfileDefaultPreferences,
  serverId: string,
  value: Pick<ProfileDefaultPreference, "mode" | "fixedProfileId">,
  profiles: readonly AgentProfile[],
): ProfileDefaultPreferences {
  if (
    !serverId ||
    (value.mode === "fixed" && !profiles.some((profile) => profile.id === value.fixedProfileId))
  )
    return preferences;
  return {
    ...preferences,
    profileDefaultsByServer: {
      ...preferences.profileDefaultsByServer,
      [serverId]: { ...preferences.profileDefaultsByServer?.[serverId], ...value },
    },
  };
}
