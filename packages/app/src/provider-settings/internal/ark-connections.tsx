import { useCallback } from "react";
import { router } from "expo-router";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import { SettingsCard, SettingsRow, SettingsSection } from "@/components/settings";
import { Button } from "@/components/ui/button";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { buildArkPageRoute } from "./ark-page-route";
import { ManagedProviderActions } from "./managed-provider-actions";
import {
  ModelManagementUpgrade,
  useModelManagementCapability,
} from "./model-management-capability";
import type { ProviderSheetFrame } from "./sheet-frame";

export function ArkConnections({
  serverId,
  frame,
}: {
  serverId: string;
  frame?: ProviderSheetFrame;
}) {
  const connected = useHostRuntimeIsConnected(serverId);
  const { config } = useDaemonConfig(serverId);
  if (!connected && !config) return null;
  return <ConnectedArkConnections key={serverId} serverId={serverId} frame={frame} />;
}
function ConnectedArkConnections({ serverId }: { serverId: string; frame?: ProviderSheetFrame }) {
  const { t } = useTranslation();
  const supported = useModelManagementCapability(serverId);
  const { config, isLoading } = useDaemonConfig(serverId);
  const add = useCallback(
    () => router.push(buildArkPageRoute(serverId, undefined, { kind: "provider", create: true })),
    [serverId],
  );
  const connections = Object.values(config?.arkConnections ?? {});
  const openDetail = useCallback(
    (id: string) => router.push(buildArkPageRoute(serverId, id)),
    [serverId],
  );
  if (!supported) return <ModelManagementUpgrade />;
  return (
    <SettingsSection title="API 模型提供方" testID="ark-connections">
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
        arkProvider
        onEdit={open}
      />
    </SettingsRow>
  );
}
