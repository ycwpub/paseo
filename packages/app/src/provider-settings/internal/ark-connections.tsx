import { useCallback, useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useToast } from "@/contexts/toast-api-context";
import { daemonConfigQueryKey } from "@/data/daemon-config";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import { confirmDialog } from "@/utils/confirm-dialog";
import { arkOperationErrorKey } from "./ark-connection-form";
import { ArkConnectionSheet } from "./ark-connection-sheet";
import type { ProviderSheetFrame } from "./sheet-frame";

export function ArkConnections({
  connected,
  ...props
}: {
  serverId: string;
  frame?: ProviderSheetFrame;
  connected?: boolean;
}) {
  return connected === false ? null : <ConnectedArkConnections key={props.serverId} {...props} />;
}

function ConnectedArkConnections({
  serverId,
  frame,
}: {
  serverId: string;
  frame?: ProviderSheetFrame;
}) {
  const { t } = useTranslation();
  const { config, isLoading } = useDaemonConfig(serverId);
  const client = useHostRuntimeClient(serverId);
  const hosts = useHosts();
  const host = hosts.find((entry) => entry.serverId === serverId)?.label ?? serverId;
  const { refresh } = useProvidersSnapshot(serverId);
  const queryClient = useQueryClient();
  const toast = useToast();
  const [editor, setEditor] = useState<{ connection?: ArkConnection } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const lifetime = useRef({ active: true, revision: 0, removing: false });
  useEffect(() => {
    const current = lifetime.current;
    current.active = true;
    return () => {
      current.active = false;
      current.revision += 1;
      current.removing = false;
    };
  }, [serverId]);
  const add = useCallback(() => {
    setError(null);
    setEditor({});
  }, []);
  const close = useCallback(() => setEditor(null), []);
  const edit = useCallback((connection: ArkConnection) => {
    setError(null);
    setEditor({ connection });
  }, []);
  const saved = useCallback(
    (result: ArkConnectionResult, refreshFailed?: boolean) => {
      close();
      if (refreshFailed) setError(t("arkConnections.errors.refresh"));
      toast.show(
        t(result.diagnostic?.verified ? "arkConnections.saved" : "arkConnections.savedUntested"),
        { variant: "success" },
      );
    },
    [close, t, toast],
  );

  const remove = useCallback(
    async (connection: ArkConnection) => {
      if (lifetime.current.removing) return;
      lifetime.current.removing = true;
      const revision = lifetime.current.revision;
      const current = () => lifetime.current.active && lifetime.current.revision === revision;
      try {
        const confirmed = await confirmDialog({
          title: t("arkConnections.removeTitle"),
          message: t("arkConnections.removeMessage", {
            name: connection.name ?? connection.endpoint,
          }),
          confirmLabel: t("arkConnections.remove"),
          destructive: true,
        });
        if (!confirmed || !current()) return;
        setRemoving(connection.id);
        setError(null);
        if (!client) {
          setError(t("arkConnections.errors.disconnected"));
          return;
        }
        if (typeof client.manageArkConnection !== "function") {
          setError(t("arkConnections.errors.unsupported"));
          return;
        }
        const result = await client.manageArkConnection({
          action: "remove",
          connectionId: connection.id,
        });
        if (!result.saved || result.connections[connection.id]) {
          if (current()) setError(t("arkConnections.errors.notRemoved"));
          return;
        }
        const refreshed = await Promise.allSettled([
          queryClient.invalidateQueries({ queryKey: daemonConfigQueryKey(serverId) }),
          refresh(),
        ]);
        if (!current()) return;
        if (refreshed.some((entry) => entry.status === "rejected"))
          setError(t("arkConnections.errors.refresh"));
        toast.show(t("arkConnections.removed"), { variant: "success" });
      } catch (failure) {
        if (current()) setError(t(arkOperationErrorKey(failure)));
      } finally {
        if (current()) {
          lifetime.current.removing = false;
          setRemoving(null);
        }
      }
    },
    [client, queryClient, refresh, serverId, t, toast],
  );
  const connections = Object.values(config?.arkConnections ?? {});

  return (
    <>
      <SettingsSection title={t("arkConnections.title")} testID="ark-connections">
        <Text style={styles.hint}>{t("arkConnections.host", { host })}</Text>
        <SettingsCard>
          {connections.map((connection) => (
            <ArkConnectionRow
              key={connection.id}
              connection={connection}
              onEdit={edit}
              onRemove={remove}
              removing={removing === connection.id}
              disabled={removing !== null}
            />
          ))}
          {connections.length === 0 ? (
            <View style={styles.empty}>
              <Text style={styles.hint}>
                {t(isLoading ? "arkConnections.loading" : "arkConnections.empty")}
              </Text>
            </View>
          ) : null}
          <SettingsRow label={t("arkConnections.add")}>
            <Button
              variant="outline"
              onPress={add}
              disabled={removing !== null}
              testID="ark-connections-add"
            >
              {t("arkConnections.add")}
            </Button>
          </SettingsRow>
        </SettingsCard>
        {error ? (
          <Text accessibilityRole="alert" style={styles.error} testID="ark-connections-error">
            {error}
          </Text>
        ) : null}
      </SettingsSection>
      <ArkConnectionSheet
        serverId={serverId}
        visible={editor !== null}
        connection={editor?.connection}
        onClose={close}
        onSaved={saved}
        frame={frame}
      />
    </>
  );
}

function ArkConnectionRow({
  connection,
  onEdit,
  onRemove,
  removing,
  disabled,
}: {
  connection: ArkConnection;
  onEdit: (connection: ArkConnection) => void;
  onRemove: (connection: ArkConnection) => Promise<void>;
  removing: boolean;
  disabled: boolean;
}) {
  const { t } = useTranslation();
  const edit = useCallback(() => onEdit(connection), [connection, onEdit]);
  const remove = useCallback(() => {
    void onRemove(connection);
  }, [connection, onRemove]);
  return (
    <SettingsRow
      label={connection.name ?? connection.endpoint}
      hint={`${connection.endpoint} · ${connection.wire_api} · ${connection.agents.join(", ")}`}
      testID={`ark-row-${connection.id}`}
    >
      <View style={styles.actions}>
        <Button
          variant="outline"
          onPress={edit}
          disabled={disabled}
          testID={`ark-edit-${connection.id}`}
        >
          {t("arkConnections.editAction")}
        </Button>
        <Button
          variant="outline"
          onPress={remove}
          loading={removing}
          disabled={disabled}
          testID={`ark-remove-${connection.id}`}
        >
          {t("arkConnections.remove")}
        </Button>
      </View>
    </SettingsRow>
  );
}

const styles = StyleSheet.create((theme) => ({
  actions: { flexDirection: "row", flexWrap: "wrap", gap: theme.spacing[2] },
  hint: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    marginBottom: theme.spacing[2],
  },
  empty: { padding: theme.spacing[4] },
  error: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[2],
  },
}));
