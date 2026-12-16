import { useCallback, useEffect, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigation } from "expo-router";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { CliLoginProfileEditor } from "./cli-login-profile-editor";
import { cliLoginProfilesQueryKey } from "./cli-login-profiles-model";
import { useCliLoginProfiles } from "./use-cli-login-profiles";

interface CliLoginProfileSettingsPageProps {
  serverId: string;
  profileId?: string;
  onDone: () => void;
}

function CliLoginProfileSettingsSession({
  serverId,
  profileId,
  onDone,
}: CliLoginProfileSettingsPageProps) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const navigation = useNavigation();
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const { profiles, isLoading, error } = useCliLoginProfiles(serverId);
  const profile = profileId ? profiles.find((candidate) => candidate.id === profileId) : undefined;
  const refresh = useCallback(
    () =>
      queryClient.invalidateQueries({ queryKey: cliLoginProfilesQueryKey(serverId), exact: true }),
    [queryClient, serverId],
  );
  const close = useCallback(() => {
    if (mounted.current && navigation.isFocused()) onDone();
  }, [navigation, onDone]);

  if (profileId && isLoading) {
    return <Text>{t("settings.host.tools.cliLogin.loading")}</Text>;
  }
  if (profileId && !isLoading && !error && !profile) {
    return <Text>{t("settings.host.tools.cliLogin.notFound")}</Text>;
  }
  return (
    <CliLoginProfileEditor
      serverId={serverId}
      profile={profile}
      onSaved={refresh}
      onClose={close}
    />
  );
}

export function CliLoginProfileSettingsPage(props: CliLoginProfileSettingsPageProps) {
  return (
    <CliLoginProfileSettingsSession
      key={JSON.stringify([props.serverId, props.profileId])}
      {...props}
    />
  );
}
