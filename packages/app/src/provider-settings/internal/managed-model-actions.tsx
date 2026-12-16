import { useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { Pencil, Trash2 } from "lucide-react-native";
import type { ArkAgent } from "@getpaseo/protocol/ark-models";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import {
  ManagementDeleteSheet,
  ManagementNameSheet,
  type ManagementDeleteTarget,
} from "./management-sheets";
import {
  ArkOperationContext,
  findArkProvider,
  isArkProvider,
  resolveArkManagedModel,
  useArkProviderIdentity,
  useModelManagement,
} from "./model-management-state";
import {
  buildModelExclusionPatch,
  buildModelRenamePatch,
  getOrdinaryProviderNativeSyncSupport,
} from "./provider-model-management";
import { managementStyles } from "./management-styles";

export function ManagedModelActions({
  serverId,
  provider,
  modelId,
  label,
  source,
  arkProvider,
  compact = false,
  hideRename = false,
}: {
  serverId: string;
  provider: string;
  modelId: string;
  label: string;
  source?: "builtin" | "custom";
  arkProvider?: boolean;
  compact?: boolean;
  hideRename?: boolean;
}) {
  const { t } = useTranslation();
  const { config, manageArk, patch, supported } = useModelManagement(serverId);
  const [action, setAction] = useState<"rename" | "delete" | null>(null);
  const ark = findArkProvider(config?.arkConnections ?? {}, provider);
  const arkIdentity = useArkProviderIdentity(
    provider,
    ark,
    arkProvider || isArkProvider(config?.arkConnections ?? {}, provider),
  );
  const operation = useContext(ArkOperationContext);
  const { id, model, resolved } = useMemo(
    () => resolveArkManagedModel(ark, modelId, provider),
    [ark, modelId, provider],
  );
  const unresolvedArk = arkIdentity && !resolved;
  const disabled = !config || unresolvedArk;
  const support = getOrdinaryProviderNativeSyncSupport(source);
  const target = useMemo<ManagementDeleteTarget>(
    () => ({
      label,
      models: [{ id, label, endpoint: model?.endpoint }],
      agents: model?.agents ?? [],
      nativeSupported: Boolean(ark),
      reason: support.status === "unsupported" ? t("modelManagement.nativeUnsupported") : undefined,
    }),
    [ark, id, label, model, support.status, t],
  );
  const rename = useCallback(() => setAction("rename"), []);
  const remove = useCallback(() => setAction("delete"), []);
  const close = useCallback(() => setAction(null), []);
  const save = useCallback(
    async (name: string) => {
      if (unresolvedArk) throw new Error("Ark model reference is unresolved");
      if (ark) await manageArk({ action: "rename-model", connectionId: ark.id, modelId: id, name });
      else await patch(buildModelRenamePatch(provider, modelId, name, supported));
    },
    [ark, id, unresolvedArk, manageArk, patch, supported, modelId, provider],
  );
  const confirmDelete = useCallback(
    async ({ sync, agent }: { sync: boolean; agent?: ArkAgent }) => {
      if (unresolvedArk) throw new Error("Ark model reference is unresolved");
      if (ark)
        await manageArk({
          action: "remove",
          connectionId: ark.id,
          modelId: id,
          scope: sync ? "agent" : "paseo",
          ...(sync ? { agent } : {}),
        });
      else
        await patch(
          buildModelExclusionPatch(provider, modelId, config?.providers[provider], supported),
        );
    },
    [ark, id, unresolvedArk, config, manageArk, patch, supported, modelId, provider],
  );
  if (!supported || (arkIdentity && !ark && !operation?.active)) return null;
  return (
    <View style={managementStyles.actions} testID={`model-actions-${modelId}`}>
      <ModelActionButtons
        hideRename={hideRename}
        compact={compact}
        rename={rename}
        remove={remove}
        disabled={disabled}
        label={label}
        id={id}
      />
      {action === "rename" ? (
        <ManagementNameSheet label={label} onSave={save} onClose={close} />
      ) : null}
      {action === "delete" ? (
        <ManagementDeleteSheet target={target} onDelete={confirmDelete} onClose={close} />
      ) : null}
    </View>
  );
}
function ModelActionButtons({
  hideRename,
  compact,
  rename,
  remove,
  disabled,
  label,
  id,
}: {
  hideRename: boolean;
  compact: boolean;
  rename: () => void;
  remove: () => void;
  disabled: boolean;
  label: string;
  id: string;
}) {
  const { t } = useTranslation();
  return (
    <>
      {!hideRename ? (
        <Button
          variant="ghost"
          size="sm"
          leftIcon={compact ? Pencil : undefined}
          onPress={rename}
          disabled={disabled}
          accessibilityLabel={t("modelManagement.modelRename") + ": " + label}
          testID={`rename-model-${id}`}
        >
          {compact ? null : t("modelManagement.rename")}
        </Button>
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        leftIcon={compact ? Trash2 : undefined}
        onPress={remove}
        disabled={disabled}
        accessibilityLabel={t("modelManagement.delete") + ": " + label}
        testID={`delete-model-${id}`}
      >
        {compact ? null : t("modelManagement.delete")}
      </Button>
    </>
  );
}
export function ManagedModelPickerRow({
  children,
  serverId,
  provider,
  modelId,
  label,
}: {
  children: ReactNode;
  serverId: string | null;
  provider: string;
  modelId: string;
  label: string;
}) {
  return (
    <View style={managementStyles.pickerRow}>
      <View style={managementStyles.identity}>{children}</View>
      {serverId ? (
        <ManagedModelActions
          compact
          serverId={serverId}
          provider={provider}
          modelId={modelId}
          label={label}
        />
      ) : null}
    </View>
  );
}
export function ManagedModelRow({
  serverId,
  provider,
  id,
  label,
  endpoint,
  children,
  source,
  arkProvider,
  onEdit,
}: {
  serverId: string;
  provider: string;
  id: string;
  label: string;
  endpoint?: string;
  children?: ReactNode;
  source?: "builtin" | "custom";
  arkProvider?: boolean;
  onEdit?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <View style={managementStyles.modelRow}>
      <View style={managementStyles.identity}>
        {children ?? (
          <>
            <Text>{label}</Text>
            {id !== label && id !== endpoint ? <Text style={managementStyles.id}>{id}</Text> : null}
            {endpoint && endpoint !== label ? (
              <Text style={managementStyles.id}>{endpoint}</Text>
            ) : null}
          </>
        )}
      </View>
      {onEdit ? (
        <Button
          variant="ghost"
          size="sm"
          onPress={onEdit}
          accessibilityLabel={t("arkConnections.editAction") + ": " + label}
          testID={`edit-model-${id}`}
        >
          {t("arkConnections.editAction")}
        </Button>
      ) : null}
      <ManagedModelActions
        serverId={serverId}
        provider={provider}
        modelId={id}
        label={label}
        source={source}
        arkProvider={arkProvider}
        hideRename={Boolean(onEdit) && Boolean(arkProvider)}
      />
    </View>
  );
}
