import { useCallback, useContext, useMemo, useState } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import type { ArkConnection, ArkConnectionResult } from "@getpaseo/protocol/ark-models";
import { normalizeArkConnection } from "@getpaseo/protocol/ark-model-normalization";
import { AdaptiveModalSheet } from "@/components/adaptive-modal-sheet";
import { Button } from "@/components/ui/button";
import { ArkProviderHierarchy } from "./ark-provider-hierarchy";
import { ManagedModelRow } from "./managed-model-actions";
import { ArkModelIdentity } from "./ark-model-identity";
import { ManagedProviderActions } from "./managed-provider-actions";
import { managementStyles } from "./management-styles";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { ArkOperationContext, useArkOperationScope } from "./model-management-state";
import { ProviderNotice } from "./provider-notice";
import {
  ModelManagementUpgrade,
  useModelManagementCapability,
} from "./model-management-capability";

function ArkModelListRow({
  serverId,
  connection,
  id,
  model,
  onEdit,
}: {
  serverId: string;
  connection: ArkConnection;
  id: string;
  model: { name?: string; endpoint: string; metadata?: { model?: string } };
  onEdit: (id: string) => void;
}) {
  const edit = useCallback(() => onEdit(id), [id, onEdit]);
  return (
    <ManagedModelRow
      serverId={serverId}
      provider={connection.id}
      arkProvider
      id={id}
      label={model.name ?? model.metadata?.model ?? model.endpoint}
      endpoint={model.endpoint}
      onEdit={edit}
    >
      <ArkModelIdentity id={id} model={model} />
    </ManagedModelRow>
  );
}

export function ArkProviderDetailSheet({
  serverId,
  connection,
  onClose,
  onSaved,
}: {
  serverId: string;
  connection: ArkConnection;
  onClose: () => void;
  onSaved?: (result: ArkConnectionResult) => void;
}) {
  const { t } = useTranslation();
  const { config } = useDaemonConfig(serverId);
  const operation = useArkOperationScope();
  const [selection, setSelection] = useState(connection);
  const selected =
    config?.arkConnections[selection.id] ?? (!config || operation.active ? selection : undefined);
  const saved = useCallback(
    (result: ArkConnectionResult) => {
      const next = result.connectionId ? result.connections[result.connectionId] : undefined;
      if (next) setSelection(next);
      onSaved?.(result);
    },
    [onSaved],
  );
  const label = (selected ?? selection).providerName ?? selection.id;
  const header = useMemo(() => ({ title: label }), [label]);
  return (
    <AdaptiveModalSheet
      visible
      onClose={onClose}
      header={header}
      desktopMaxWidth={720}
      testID={`ark-provider-detail-${selection.id}`}
    >
      <ArkOperationContext.Provider value={operation}>
        {selected ? (
          <ArkProviderDetail
            serverId={serverId}
            connection={selected}
            onDeleted={onClose}
            onSaved={saved}
          />
        ) : (
          <ProviderNotice
            message={t("settings.providers.detail.notOnHost")}
            testID="provider-detail-missing"
          />
        )}
      </ArkOperationContext.Provider>
    </AdaptiveModalSheet>
  );
}

export function ArkProviderDetail({
  serverId,
  connection,
  onDeleted,
  onSaved,
  deleteRequested,
  onDeleteClosed,
  onDeleteOpened,
}: {
  serverId: string;
  connection: ArkConnection;
  onDeleted?: () => void;
  onSaved?: (result: ArkConnectionResult) => void;
  deleteRequested?: boolean;
  onDeleteClosed?: () => void;
  onDeleteOpened?: () => void;
}) {
  const { t } = useTranslation();
  const supported = useModelManagementCapability(serverId);
  const { config } = useDaemonConfig(serverId);
  const operation = useContext(ArkOperationContext);
  const [editingProvider, setEditingProvider] = useState(false);
  const [editingModel, setEditingModel] = useState<"new" | string | null>(null);
  const addModel = useCallback(() => setEditingModel("new"), []);
  const editProvider = useCallback(() => setEditingProvider(true), []);
  const editModel = useCallback((id: string) => setEditingModel(id), []);
  const closeProvider = useCallback(() => setEditingProvider(false), []);
  const closeModel = useCallback(() => setEditingModel(null), []);
  const normalized = normalizeArkConnection(connection);
  const models = Object.entries(normalized.models);
  const label = connection.providerName ?? connection.id;
  if (config && !config.arkConnections[connection.id] && !operation?.active)
    return (
      <ProviderNotice
        message={t("settings.providers.detail.notOnHost")}
        testID="provider-detail-missing"
      />
    );
  if (!supported) return <ModelManagementUpgrade />;
  return (
    <View style={managementStyles.body}>
      <Text style={managementStyles.id}>{connection.id}</Text>
      <Text>
        {connection.base_url} · {connection.wire_api}
      </Text>
      <Text>{connection.agents.join(", ")}</Text>
      <ManagedProviderActions
        serverId={serverId}
        provider={connection.id}
        arkProvider
        label={label}
        onDeleted={onDeleted}
        deleteRequested={deleteRequested}
        onDeleteClosed={onDeleteClosed}
        onDeleteOpened={onDeleteOpened}
      />
      <View style={managementStyles.actions}>
        <Button variant="outline" onPress={addModel} testID={`ark-add-model-${connection.id}`}>
          {t("modelManagement.addModel")}
        </Button>
        <Button variant="outline" onPress={editProvider} testID={`ark-edit-${connection.id}`}>
          {t("arkConnections.editProvider")}
        </Button>
      </View>
      <Text>{t("modelManagement.models")}</Text>
      {models.map(([id, model]) => (
        <ArkModelListRow
          key={id}
          serverId={serverId}
          connection={connection}
          id={id}
          model={model}
          onEdit={editModel}
        />
      ))}
      {!models.length ? <Text>{t("modelManagement.empty")}</Text> : null}
      {editingProvider ? (
        <ArkProviderHierarchy
          serverId={serverId}
          connection={connection}
          onClose={closeProvider}
          onSaved={onSaved}
        />
      ) : null}
      {editingModel !== null ? (
        <ArkProviderHierarchy
          serverId={serverId}
          startModel
          connection={connection}
          modelId={editingModel === "new" ? undefined : (editingModel ?? undefined)}
          onClose={closeModel}
          onSaved={onSaved}
        />
      ) : null}
    </View>
  );
}
