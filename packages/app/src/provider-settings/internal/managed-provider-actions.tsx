import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import { useCallback, useContext, useMemo, useState } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  ManagementDeleteSheet,
  ManagementNameSheet,
  type ManagementDeleteTarget,
} from "./management-sheets";
import {
  ArkOperationContext,
  arkManagementModels,
  findArkProvider,
  isArkProvider,
  useArkProviderIdentity,
  useModelManagement,
} from "./model-management-state";
import { ModelManagementUpgrade } from "./model-management-capability";
import {
  buildProviderExclusionPatch,
  getOrdinaryProviderNativeSyncSupport,
} from "./provider-model-management";
import { managementStyles } from "./management-styles";

export function ManagedProviderActions({
  serverId,
  provider,
  label,
  source,
  arkProvider,
  onDeleted,
  onDetails,
  onEdit,
  detailsTestID,
  deleteRequested,
  onDeleteClosed,
  onDeleteOpened,
}: {
  serverId: string;
  provider: string;
  label: string;
  source?: "builtin" | "custom";
  arkProvider?: boolean;
  onDeleted?: () => void;
  onDetails?: () => void;
  onEdit?: () => void;
  detailsTestID?: string;
  deleteRequested?: boolean;
  onDeleteClosed?: () => void;
  onDeleteOpened?: () => void;
}) {
  const { t } = useTranslation();
  const { config, entries, manageArk, patch, supported } = useModelManagement(serverId);
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  const ark = findArkProvider(config?.arkConnections ?? {}, provider);
  const arkIdentity = useArkProviderIdentity(
    provider,
    ark,
    arkProvider || isArkProvider(config?.arkConnections ?? {}, provider),
  );
  const operation = useContext(ArkOperationContext);
  const support = getOrdinaryProviderNativeSyncSupport(source);
  const entry = entries?.find((candidate) => candidate.provider === provider);
  const target = useMemo<ManagementDeleteTarget>(
    () => ({
      label,
      models: ark
        ? Object.entries(arkManagementModels(ark)).map(([id, model]) => ({
            id,
            label: model.name ?? model.endpoint,
            endpoint: model.endpoint,
          }))
        : (entry?.models ?? []).map((model) => ({ id: model.id, label: model.label })),
      agents: ark?.agents ?? [],
      nativeSupported: Boolean(ark),
      reason: support.status === "unsupported" ? t("modelManagement.nativeUnsupported") : undefined,
    }),
    [ark, entry, label, support.status, t],
  );
  const rename = useCallback(() => setAction("rename"), []);
  const remove = useCallback(() => {
    onDeleteOpened?.();
    setAction("delete");
  }, [onDeleteOpened]);
  const close = useCallback(() => {
    setAction(null);
    onDeleteClosed?.();
  }, [onDeleteClosed]);
  const save = useCallback(
    async (name: string) => {
      if (arkIdentity && !ark) throw new Error("Ark connection is missing");
      if (ark) await manageArk({ action: "rename-provider", connectionId: ark.id, name });
      else await patch({ providers: { [provider]: { label: name } } });
    },
    [ark, arkIdentity, manageArk, patch, provider],
  );
  const confirmDelete = useCallback(
    async ({ sync, agent }: { sync: boolean; agent?: ArkAgent }) => {
      if (arkIdentity && !ark) throw new Error("Ark connection is missing");
      if (ark)
        await manageArk({
          action: "remove",
          connectionId: ark.id,
          scope: sync ? "agent" : "paseo",
          ...(sync ? { agent } : {}),
        });
      else {
        const exclusion = buildProviderExclusionPatch(provider, supported);
        await patch({
          providers: {
            [provider]: {
              ...exclusion.providers?.[provider],
              label: config?.providers[provider]?.label ?? label,
              ...(entry?.description
                ? { description: config?.providers[provider]?.description ?? entry.description }
                : {}),
            },
          },
        });
      }
    },
    [ark, arkIdentity, config, entry, label, manageArk, patch, supported, provider],
  );
  const missingArk = arkIdentity && !ark;
  const disabled = !config || missingArk;
  const actionProviderId = ark?.id ?? provider;
  if (missingArk && !operation?.active) return null;
  return (
    <View style={managementStyles.actions}>
      <ProviderActionButtons
        supported={supported}
        disabled={disabled}
        detailsDisabled={supported && !config}
        provider={actionProviderId}
        label={label}
        rename={rename}
        remove={remove}
        onDetails={onDetails}
        onEdit={onEdit}
        detailsTestID={detailsTestID ?? `provider-details-${provider}`}
      />
      {action === "rename" ? (
        <ManagementNameSheet label={label} onSave={save} onClose={close} />
      ) : null}
      {action === "delete" || deleteRequested ? (
        <ManagementDeleteSheet
          target={target}
          onDelete={confirmDelete}
          onDeleted={onDeleted}
          onClose={close}
        />
      ) : null}
    </View>
  );
}

function ProviderActionButtons({
  supported,
  disabled,
  detailsDisabled,
  provider,
  label,
  rename,
  remove,
  onDetails,
  onEdit,
  detailsTestID,
}: {
  supported: boolean;
  disabled: boolean;
  detailsDisabled: boolean;
  provider: string;
  label: string;
  rename: () => void;
  remove: () => void;
  onDetails?: () => void;
  onEdit?: () => void;
  detailsTestID: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      {supported && onEdit ? (
        <Button
          variant="ghost"
          size="sm"
          onPress={onEdit}
          disabled={disabled}
          testID={`edit-provider-${provider}`}
          accessibilityLabel={t("arkConnections.editAction") + ": " + label}
        >
          {t("arkConnections.editAction")}
        </Button>
      ) : null}
      {supported && !onEdit && (
        <Button
          variant="ghost"
          size="sm"
          onPress={rename}
          disabled={disabled}
          accessibilityLabel={t("modelManagement.providerRename") + ": " + label}
          testID={`rename-provider-${provider}`}
        >
          {t("modelManagement.rename")}
        </Button>
      )}
      {!supported && !onDetails && <ModelManagementUpgrade />}
      {onDetails && (
        <Button
          variant="ghost"
          size="sm"
          onPress={onDetails}
          disabled={detailsDisabled}
          testID={detailsTestID}
        >
          {t("modelManagement.details")}
        </Button>
      )}
      {supported && !onDetails && (
        <Button
          variant="ghost"
          size="sm"
          onPress={remove}
          disabled={disabled}
          accessibilityLabel={t("modelManagement.delete") + ": " + label}
          testID={`delete-provider-${provider}`}
        >
          {t("modelManagement.delete")}
        </Button>
      )}
    </>
  );
}
