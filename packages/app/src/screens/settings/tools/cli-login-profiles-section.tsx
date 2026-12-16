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
  cliLoginStatusBadgeKey,
  type CliLoginCommandResult,
  type CliLoginProfileGateway,
  type CliLoginProfileOperation,
} from "./cli-login-profiles-model";
import { useCliLoginProfiles } from "./use-cli-login-profiles";
import { useCliLoginProfileDeletion } from "./use-cli-login-profile-deletion";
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
}: {
  profile: CliLoginProfile;
  serverId: string;
  gateway: CliLoginProfileGateway | null;
  connected: boolean;
  onEdit: (id: string) => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState<CliLoginProfileOperation | null>(null);
  const [result, setResult] = useState<
    (CliLoginCommandResult & { operation: CliLoginProfileOperation }) | null
  >(null);
  const bytedcliSupported = useHostFeature(serverId, "cliLoginBytedcli");
  const canRun = connected && (profile.adapter !== "bytedcli" || bytedcliSupported);
  const [runError, setRunError] = useState<string | null>(null);
  const deletion = useCliLoginProfileDeletion({
    serverId,
    id: profile.id,
    gateway,
    enabled: connected,
  });

  const run = useCallback(
    async (operation: CliLoginProfileOperation) => {
      if (!gateway || !canRun || busy) return;
      setBusy(operation);
      setRunError(null);
      try {
        const payload = await gateway.runCliLoginProfile(profile.id, operation);
        if (payload.error) throw new Error(payload.error);
        if (payload.result) setResult({ operation, ...payload.result });
      } catch (error) {
        setRunError(error instanceof Error ? error.message : String(error));
      } finally {
        setBusy(null);
      }
    },
    [busy, canRun, gateway, profile.id],
  );

  const statusBadge = useMemo(() => {
    const key = cliLoginStatusBadgeKey(result);
    const variants = {
      statusOk: "success",
      statusPending: "warning",
      statusError: "error",
      statusLoggedOut: "error",
      statusUnknown: "muted",
    } as const;
    const variant = variants[key];
    return { label: t(`settings.host.tools.cliLogin.${key}`), variant };
  }, [result, t]);

  const { deleteProfile } = deletion;
  const handleEdit = useCallback(() => onEdit(profile.id), [onEdit, profile.id]);
  const handleDelete = useCallback(() => void deleteProfile(), [deleteProfile]);
  const runStatus = useCallback(() => void run("status"), [run]);
  const runLogin = useCallback(() => void run("login"), [run]);
  const runRefresh = useCallback(() => void run("refresh"), [run]);
  const runCredential = useCallback(() => void run("credential"), [run]);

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
            variant="ghost"
            disabled={!canRun || busy !== null}
            loading={busy === "status"}
            onPress={runStatus}
          >
            {t("settings.host.tools.cliLogin.checkStatus")}
          </Button>
          <Button
            size="sm"
            variant="default"
            disabled={!canRun || busy !== null}
            loading={busy === "login"}
            onPress={runLogin}
          >
            {t("settings.host.tools.cliLogin.login")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canRun || busy !== null}
            loading={busy === "refresh"}
            onPress={runRefresh}
          >
            {t("settings.host.tools.cliLogin.refresh")}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={!canRun || busy !== null}
            loading={busy === "credential"}
            onPress={runCredential}
          >
            {t("settings.host.tools.cliLogin.credential")}
          </Button>
        </View>
        {profile.adapter === "bytedcli" && !bytedcliSupported ? (
          <Alert
            variant="warning"
            description={t("settings.host.tools.cliLogin.bytedcliUnsupported")}
          />
        ) : null}
        {deletion.error ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {deletion.error}
          </Text>
        ) : null}
        {runError ? (
          <Text accessibilityRole="alert" style={settingsStyles.rowError}>
            {runError}
          </Text>
        ) : null}
        {result ? (
          <View style={styles.runResult}>
            <RunOutput operation={result.operation} output={result.stdout} />
            {result.stderr.trim() ? (
              <RunOutput operation={result.operation} output={result.stderr} />
            ) : null}
            {result.error ? (
              <Text accessibilityRole="alert" style={settingsStyles.rowError}>
                {result.error}
              </Text>
            ) : null}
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
  const createProfile = useCallback(
    () => router.push(buildCliLoginProfileSettingsRoute(serverId)),
    [serverId],
  );
  const editProfile = useCallback(
    (id: string) => router.push(buildCliLoginProfileSettingsRoute(serverId, id)),
    [serverId],
  );
  const { isRefreshing, refresh } = catalog;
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
          onPress={refresh}
        >
          {t("settings.host.tools.cliLogin.refreshList")}
        </Button>
      </View>
    ),
    [connected, canRefresh, isRefreshing, refresh, createProfile, t],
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
