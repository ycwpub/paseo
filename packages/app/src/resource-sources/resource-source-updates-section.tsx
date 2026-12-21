import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { RefreshCw } from "lucide-react-native";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { SettingsSelect, SettingsSection } from "@/components/settings";
import { settingsStyles } from "@/styles/settings";
import type { ResourceSourceKind, ResourceSourceUpdateItem } from "./model";
import { useResourceSourceUpdates } from "./use-resource-source-updates";

function formatCheckedAt(timestamp: number): string {
  return new Date(timestamp).toLocaleString();
}

function UpdateRow({
  item,
  updating,
  disabled,
  onUpdate,
}: {
  item: ResourceSourceUpdateItem;
  updating: boolean;
  disabled: boolean;
  onUpdate: (item: ResourceSourceUpdateItem) => void;
}) {
  const { t } = useTranslation();
  const handleUpdate = useCallback(() => onUpdate(item), [item, onUpdate]);
  const meta = [
    t(`settings.host.resourceSources.resourceTypes.${item.resourceType}`),
    item.pluginDisplayName,
  ].join(" · ");
  const version =
    item.currentLabel && item.targetLabel
      ? `${item.currentLabel} → ${item.targetLabel}`
      : item.targetLabel;
  return (
    <View style={styles.updateRow} testID={`resource-source-update-${item.id}`}>
      <View style={settingsStyles.rowContent}>
        <Text style={settingsStyles.rowTitle}>{item.resourceName}</Text>
        <Text style={settingsStyles.rowHint}>{meta}</Text>
        {version ? <Text style={styles.versionHint}>{version}</Text> : null}
      </View>
      <Button
        size="sm"
        variant="outline"
        loading={updating}
        disabled={disabled}
        onPress={handleUpdate}
        accessibilityLabel={t("settings.host.resourceSources.updateNamed", {
          name: item.resourceName,
        })}
      >
        {t("settings.host.resourceSources.update")}
      </Button>
    </View>
  );
}

export function ResourceSourceUpdatesSection({
  serverId,
  kind,
}: {
  serverId: string;
  kind: ResourceSourceKind;
}) {
  const { t } = useTranslation();
  const {
    supported,
    connected,
    sourceKey,
    sourceOptions,
    setSourceKey,
    items,
    lastCheckedAt,
    checking,
    updating,
    updatingPluginIds,
    error,
    checkNow,
    updateItems,
    updateAll,
  } = useResourceSourceUpdates(serverId, kind);
  const title = t(`settings.host.resourceSources.titles.${kind}`);
  const handleCheck = useCallback(() => void checkNow(), [checkNow]);
  const handleUpdateAll = useCallback(() => void updateAll(), [updateAll]);
  const handleUpdateOne = useCallback(
    (item: ResourceSourceUpdateItem) => void updateItems([item]),
    [updateItems],
  );

  const lastCheckedLabel = useMemo(
    () =>
      lastCheckedAt === null
        ? t("settings.host.resourceSources.neverChecked")
        : t("settings.host.resourceSources.lastChecked", {
            time: formatCheckedAt(lastCheckedAt),
          }),
    [t, lastCheckedAt],
  );
  const trailing = useMemo(
    () => (
      <Button
        size="sm"
        variant="ghost"
        leftIcon={RefreshCw}
        loading={checking}
        disabled={!connected}
        onPress={handleCheck}
        testID={`resource-source-${kind}-check`}
      >
        {t("settings.host.resourceSources.checkNow")}
      </Button>
    ),
    [checking, connected, handleCheck, kind, t],
  );

  if (!supported) return null;

  return (
    <SettingsSection title={title} trailing={trailing} testID={`resource-source-${kind}`}>
      <View style={settingsStyles.card}>
        <SettingsSelect
          label={t("settings.host.resourceSources.sourceLabel")}
          hint={t("settings.host.resourceSources.sourceHint")}
          value={sourceKey}
          options={sourceOptions}
          onValueChange={setSourceKey}
          disabled={!connected}
          testID={`resource-source-${kind}-select`}
        />
        <View style={styles.statusRow}>
          <View style={settingsStyles.rowContent}>
            <Text style={settingsStyles.rowHint}>{lastCheckedLabel}</Text>
            <Text style={settingsStyles.rowHint}>
              {t("settings.host.resourceSources.intervalHint")}
            </Text>
          </View>
        </View>
        {error ? (
          <View style={styles.alertRow}>
            <Alert
              variant="error"
              title={t("settings.host.resourceSources.checkFailed")}
              description={error}
              testID={`resource-source-${kind}-error`}
            />
          </View>
        ) : null}
        {items.length > 0 ? (
          <>
            <View style={styles.updatesHeader}>
              <Text style={settingsStyles.rowTitle}>
                {t("settings.host.resourceSources.availableUpdates", { count: items.length })}
              </Text>
              <Button
                size="sm"
                variant="default"
                loading={updating}
                disabled={!connected || updating}
                onPress={handleUpdateAll}
                testID={`resource-source-${kind}-update-all`}
              >
                {t("settings.host.resourceSources.updateAll")}
              </Button>
            </View>
            {items.map((item) => (
              <UpdateRow
                key={item.id}
                item={item}
                updating={updatingPluginIds.has(item.pluginId)}
                disabled={!connected || updating}
                onUpdate={handleUpdateOne}
              />
            ))}
          </>
        ) : (
          <View style={styles.statusRow}>
            <Text style={settingsStyles.rowHint}>{t("settings.host.resourceSources.empty")}</Text>
          </View>
        )}
      </View>
    </SettingsSection>
  );
}

const styles = StyleSheet.create((theme) => ({
  statusRow: {
    flexDirection: "row",
    alignItems: "center",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  alertRow: {
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  updatesHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  updateRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    borderTopWidth: 1,
    borderTopColor: theme.colors.border,
  },
  versionHint: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    marginTop: theme.spacing[1],
  },
}));
