import { useCallback, useState } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { ArkProviderSheet } from "./ark-provider-sheet";
import { ArkProviderDetailSheet } from "./ark-provider-detail";
import { ManagedProviderActions } from "./managed-provider-actions";
import {
  ModelManagementUpgrade,
  useModelManagementCapability,
} from "./model-management-capability";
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
  const supported = useModelManagementCapability(serverId);
  const { config, isLoading } = useDaemonConfig(serverId);
  const [editing, setEditing] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailSnapshot, setDetailSnapshot] = useState<
    import("@getpaseo/protocol/ark-models").ArkConnection | null
  >(null);
  const add = useCallback(() => setEditing(true), []);
  const close = useCallback(() => setEditing(false), []);
  const closeDetail = useCallback(() => {
    setDetailId(null);
    setDetailSnapshot(null);
  }, []);
  const saved = useCallback(
    (result: import("@getpaseo/protocol/ark-models").ArkConnectionResult) => {
      setEditing(false);
      setDetailId(result.connectionId ?? null);
      setDetailSnapshot(
        result.connectionId ? (result.connections[result.connectionId] ?? null) : null,
      );
    },
    [],
  );
  const connections = Object.values(config?.arkConnections ?? {});
  const detail = detailId ? (config?.arkConnections?.[detailId] ?? detailSnapshot) : undefined;
  const openDetail = useCallback(
    (id: string) => {
      setDetailId(id);
      setDetailSnapshot(config?.arkConnections[id] ?? null);
    },
    [config],
  );
  if (!supported) return <ModelManagementUpgrade />;
  return (
    <>
      <SettingsSection title={t("arkConnections.title")} testID="ark-connections">
        <SettingsCard>
          {connections.map((connection) => (
            <ArkProviderListRow
              key={connection.id}
              serverId={serverId}
              connection={connection}
              onDetails={openDetail}
            />
          ))}
          {!connections.length ? (
            <Text>{t(isLoading ? "arkConnections.loading" : "arkConnections.empty")}</Text>
          ) : null}
          <SettingsRow label={t("arkConnections.addProvider")}>
            <Button variant="outline" onPress={add} testID="ark-connections-add">
              {t("arkConnections.addProvider")}
            </Button>
          </SettingsRow>
        </SettingsCard>
      </SettingsSection>
      <ArkProviderSheet
        serverId={serverId}
        visible={editing}
        onClose={close}
        onSaved={saved}
        frame={frame}
      />
      {detail ? (
        <ArkProviderDetailSheet
          serverId={serverId}
          connection={detail}
          onClose={closeDetail}
          onSaved={saved}
        />
      ) : null}
    </>
  );
}
function ArkProviderListRow({
  serverId,
  connection,
  onDetails,
}: {
  serverId: string;
  connection: import("@getpaseo/protocol/ark-models").ArkConnection;
  onDetails: (id: string) => void;
}) {
  const open = useCallback(() => onDetails(connection.id), [connection.id, onDetails]);
  return (
    <SettingsRow
      label={connection.providerName ?? connection.id}
      hint={connection.base_url}
      testID={`ark-row-${connection.id}`}
    >
      <ManagedProviderActions
        serverId={serverId}
        provider={connection.id}
        label={connection.providerName ?? connection.id}
        onDetails={open}
        detailsTestID={`ark-details-${connection.id}`}
      />
    </SettingsRow>
  );
}
