import React, { useCallback, useState } from "react";
import type { AgentProfile } from "@getpaseo/protocol/messages";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { Button } from "@/components/ui/button";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useProfileDefaultPreferences } from "./profile-default-store";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useAgentProfiles } from "../internal/use-agent-profiles";
import { resolveProfileDefault, setProfileDefault } from "./profile-defaults";

export function ProfileDefaultSettings({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const { preferences, isLoading, updatePreferences } = useProfileDefaultPreferences();
  const { profiles, isSupported } = useAgentProfiles(serverId);
  const { entries } = useProvidersSnapshot(serverId, { cwd: null });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const preference = preferences.profileDefaultsByServer?.[serverId];
  const mode = preference?.mode ?? "remember-last";
  const available = (entries ?? [])
    .filter((entry) => entry.status === "ready")
    .map((entry) => entry.provider);
  const resolved = resolveProfileDefault(preferences, serverId, profiles ?? [], available);
  const fixed = profiles?.find((profile) => profile.id === preference?.fixedProfileId);
  const save = useCallback(
    async (nextMode: "fixed" | "remember-last", fixedProfileId?: string) => {
      if (!profiles) return;
      setSaving(true);
      setError(null);
      try {
        await updatePreferences((current) =>
          setProfileDefault(
            current,
            serverId,
            { mode: nextMode, ...(fixedProfileId ? { fixedProfileId } : {}) },
            profiles,
          ),
        );
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        setSaving(false);
      }
    },
    [profiles, serverId, updatePreferences],
  );
  const handleRememberLast = useCallback(() => void save("remember-last"), [save]);
  const handleFixed = useCallback(
    () => void save("fixed", fixed?.id ?? resolved?.id ?? profiles?.[0]?.id),
    [fixed?.id, profiles, resolved?.id, save],
  );
  const handlePick = useCallback((id: string) => void save("fixed", id), [save]);
  if (!isSupported || !profiles) return null;
  return (
    <SettingsSection title={t("profileDefault.title")} testID="profile-default-settings">
      <View style={settingsStyles.card}>
        <View style={styles.content}>
          <Text style={settingsStyles.rowHint}>{t("profileDefault.hint")}</Text>
          <Button
            testID="profile-default-remember-last"
            variant={mode === "remember-last" ? "default" : "outline"}
            disabled={saving || isLoading}
            onPress={handleRememberLast}
          >
            {t("profileDefault.rememberLast")}
          </Button>
          <Button
            testID="profile-default-fixed"
            variant={mode === "fixed" ? "default" : "outline"}
            disabled={saving || isLoading || profiles.length === 0}
            onPress={handleFixed}
          >
            {t("profileDefault.fixed")}
          </Button>
          {mode === "fixed"
            ? profiles.map((profile) => (
                <ProfileDefaultOption
                  key={profile.id}
                  profile={profile}
                  selected={preference?.fixedProfileId === profile.id}
                  disabled={saving || isLoading}
                  onPick={handlePick}
                />
              ))
            : null}
          <Text style={settingsStyles.rowHint}>
            {resolved
              ? t("profileDefault.current", { name: resolved.name })
              : t("profileDefault.fallback")}
          </Text>
          {error ? (
            <Text accessibilityRole="alert">{t("profileDefault.saveError", { error })}</Text>
          ) : null}
        </View>
      </View>
    </SettingsSection>
  );
}
function ProfileDefaultOption({
  profile,
  selected,
  disabled,
  onPick,
}: {
  profile: AgentProfile;
  selected: boolean;
  disabled: boolean;
  onPick: (id: string) => void;
}) {
  const handlePress = useCallback(() => onPick(profile.id), [onPick, profile.id]);
  return (
    <Button
      testID={`profile-default-pick-${profile.id}`}
      variant={selected ? "default" : "ghost"}
      disabled={disabled}
      onPress={handlePress}
    >
      {profile.name}
    </Button>
  );
}
const styles = StyleSheet.create((theme) => ({
  content: { padding: theme.spacing[4], gap: theme.spacing[3] },
}));
