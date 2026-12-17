import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RefreshCw } from "lucide-react-native";
import { router } from "expo-router";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { StatusBadge } from "@/components/ui/status-badge";
import { SettingsSection } from "@/components/settings/headings/settings-section";
import { settingsStyles } from "@/styles/settings";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useHostFeature } from "@/runtime/host-features";
import { buildCliLoginProfileSettingsRoute } from "@/utils/host-feature-routes";
import {
  maskSecrets,
  type CliLoginProfileGateway,
  type CliLoginProfileOperation,
} from "./cli-login-profiles-model";
import { useCliLoginProfiles } from "./use-cli-login-profiles";
import { useCliLoginProfileDeletion } from "./use-cli-login-profile-deletion";
import { useCliLoginProfileRunModel } from "./use-cli-login-profile-run-model";
import type { CliLoginProfile } from "@getpaseo/protocol/tools/cli-login-profiles";

function RunOutput({ operation, output }: { operation: CliLoginProfileOperation; output: string }) {
  const { t } = useTranslation();
  const masked = operation === "credential" ? maskSecrets(output) : output;
  const label = t(`settings.host.tools.cliLogin.operations.${operation}`);
  if (!masked.trim()) {
    return (
      <Text style={settingsStyles.rowHint}>
        {t("settings.host.tools.cliLogin.noOutput", { operation: label })}
      </Text>
    );
  }
  return (
    <View style={styles.runOutput}>
      <Text style={settingsStyles.rowHint}>{label}</Text>
      <Text selectable style={styles.code} testID={`cli-login-${operation}-output`}>
        {masked}
      </Text>
    </View>
  );
}

function CliLoginProfileRow({
  profile,
  serverId,
  gateway,
  connected,
  onEdit,
  refreshKey,
}: {
  profile: CliLoginProfile;
  serverId: string;
  gateway: CliLoginProfileGateway | null;
  connected: boolean;
  onEdit: (id: string) => void;
  refreshKey: number;
}) {
  const { t } = useTranslation();
  const bytedcliSupported = useHostFeature(serverId, "cliLoginBytedcli");
  const customAdaptersSupported = useHostFeature(serverId, "cliLoginCustomAdapters");
  const unsupported =
    (profile.adapter === "bytedcli" && !bytedcliSupported) ||
    (Boolean(profile.customAdapter) && !customAdaptersSupported);
  const canRun = connected && !unsupported;
  const { model, state } = useCliLoginProfileRunModel({
    profile,
    gateway,
    enabled: canRun,
    refreshKey,
  });
  const { busy, operationResult, credentialResult, statusResult } = state;
  const actionableOperation =
    operationResult &&
    (operationResult.error ||
      operationResult.exitCode !== 0 ||
      (operationResult.loginState === "pending" && state.statusKey !== "statusOk"));
  const result = actionableOperation
    ? operationResult
    : ([credentialResult, statusResult, operationResult].find(
        (entry) => entry && (entry.stdout.trim() || entry.stderr.trim()),
      ) ?? null);
  const deletion = useCliLoginProfileDeletion({
    serverId,
    id: profile.id,
    gateway,
    enabled: connected,
  });

  const statusBadge = useMemo(() => {
    const key = state.statusKey;
    const variants = {
      statusOk: "success",
      statusPending: "warning",
      statusError: "error",
      statusLoggedOut: "error",
      statusUnknown: "muted",
    } as const;
    const variant = variants[key];
    const label = key === "statusUnknown" && busy === "status" ? "statusChecking" : key;
    return { label: t(`settings.host.tools.cliLogin.${label}`), variant };
  }, [state.statusKey, busy, t]);

  const { deleteProfile } = deletion;
  const handleEdit = useCallback(() => onEdit(profile.id), [onEdit, profile.id]);
  const handleDelete = useCallback(() => void deleteProfile(), [deleteProfile]);
  const runLogin = useCallback(() => void model.run("login"), [model]);
  const runRefresh = useCallback(() => void model.run("refresh"), [model]);

  return (
    <View style={settingsStyles.card} testID={`cli-login-profile-${profile.id}`}>
      <View style={styles.profile}>
        <View style={styles.row}>
          <View style={styles.name}>
            <Text style={settingsStyles.rowTitle}>{profile.name}</Text>
            <Text style={settingsStyles.rowHint}>{profile.command}</Text>
          </View>
          <StatusBadge label={statusBadge.label} variant={statusBadge.variant} />
          <Button
            size="sm"
            variant="ghost"
            disabled={!connected || deletion.pending}
            onPress={handleEdit}
            accessibilityLabel={t("settings.host.tools.cliLogin.editProfile", {
              name: profile.name,
            })}
          >
            {t("settings.host.tools.cliLogin.edit")}
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!connected || deletion.pending}
            loading={deletion.pending}
            onPress={handleDelete}
            accessibilityLabel={t("settings.host.tools.cliLogin.deleteProfile", {
              name: profile.name,
            })}
          >
            {t("settings.host.tools.cliLogin.delete")}
          </Button>
        </View>
        <View style={styles.row}>
          <Button
            size="sm"
            variant="default"
            disabled={!state.canLogin}
            loading={busy === "login"}
            onPress={runLogin}
          >
            {t("settings.host.tools.cliLogin.login")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!state.canRefresh}
            loading={busy === "refresh"}
            onPress={runRefresh}
          >
            {t("settings.host.tools.cliLogin.refresh")}
          </Button>
        </View>
        {profile.refreshArgs.length === 0 ? (
          <Text style={settingsStyles.rowHint}>
            {t("settings.host.tools.cliLogin.refreshNotConfigured")}
          </Text>
        ) : null}
        {unsupported ? (
          <Alert
            variant="warning"
            description={t(
              `settings.host.tools.cliLogin.${profile.customAdapter ? "customAdapterUnsupported" : "loginMethodUnsupported"}`,
            )}
          />
        ) : null}
        {deletion.error ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {deletion.error}
          </Text>
        ) : null}
        {state.error ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {state.error}
          </Text>
        ) : null}
        {result ? (
          <View style={styles.runResult}>
            <RunOutput
              operation={result.operation}
              output={[result.stdout, result.stderr].filter((output) => output.trim()).join("\n")}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function CliLoginProfilesSection({ serverId }: { serverId: string }) {
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  const connected = useHostRuntimeIsConnected(serverId) && Boolean(client);
  const catalog = useCliLoginProfiles(serverId);
  const [refreshKey, setRefreshKey] = useState(0);
  const createProfile = useCallback(
    () => router.push(buildCliLoginProfileSettingsRoute(serverId)),
    [serverId],
  );
  const editProfile = useCallback(
    (id: string) => router.push(buildCliLoginProfileSettingsRoute(serverId, id)),
    [serverId],
  );
  const { isRefreshing, refresh } = catalog;
  const refreshAll = useCallback(async () => {
    await refresh();
    setRefreshKey((key) => key + 1);
  }, [refresh]);
  const canRefresh = connected && !catalog.isLoading;
  const profilesContent = useMemo(() => {
    if (!connected || catalog.isLoading || catalog.error) return null;
    if (catalog.profiles.length === 0) {
      return <Text style={settingsStyles.rowHint}>{t("settings.host.tools.cliLogin.empty")}</Text>;
    }
    return catalog.profiles.map((profile) => (
      <CliLoginProfileRow
        key={profile.id}
        profile={profile}
        serverId={serverId}
        gateway={client}
        connected={connected}
        onEdit={editProfile}
        refreshKey={refreshKey}
      />
    ));
  }, [
    connected,
    catalog.isLoading,
    catalog.error,
    catalog.profiles,
    t,
    serverId,
    client,
    editProfile,
    refreshKey,
  ]);

  const trailing = useMemo(
    () => (
      <View style={styles.row}>
        <Button size="sm" variant="default" disabled={!connected} onPress={createProfile}>
          {t("settings.host.tools.cliLogin.create")}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          leftIcon={RefreshCw}
          disabled={!canRefresh}
          loading={isRefreshing}
          onPress={refreshAll}
        >
          {t("settings.host.tools.cliLogin.refreshList")}
        </Button>
      </View>
    ),
    [connected, canRefresh, isRefreshing, refreshAll, createProfile, t],
  );

  return (
    <SettingsSection title={t("settings.host.tools.cliLogin.title")} trailing={trailing}>
      <Text style={settingsStyles.rowHint}>{t("settings.host.tools.cliLogin.description")}</Text>
      {!connected ? (
        <Alert variant="warning" description={t("settings.host.tools.cliLogin.offline")} />
      ) : null}
      {connected && catalog.isLoading ? (
        <Text style={settingsStyles.rowHint}>{t("settings.host.tools.cliLogin.loading")}</Text>
      ) : null}
      {connected && catalog.error ? (
        <Alert
          variant="error"
          title={t("settings.host.tools.cliLogin.loadFailed")}
          description={catalog.error}
        />
      ) : null}
      {connected && !catalog.isLoading && catalog.configError ? (
        <Alert
          variant="warning"
          title={t("settings.host.tools.cliLogin.configError")}
          description={catalog.configError}
        />
      ) : null}
      {profilesContent}
      {connected && catalog.configPath ? (
        <Text selectable style={settingsStyles.rowHint}>
          {t("settings.host.tools.cliLogin.configPath", { path: catalog.configPath })}
        </Text>
      ) : null}
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  profile: {
    padding: theme.spacing[4],
    gap: theme.spacing[3],
  },
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  name: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 200,
    minWidth: 0,
  },
  code: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 1,
  },
  runResult: {
    gap: theme.spacing[2],
  },
  runOutput: {
    gap: theme.spacing[1],
  },
}));
