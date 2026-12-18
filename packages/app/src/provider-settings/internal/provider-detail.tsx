import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { ProviderInstallationSection } from "@/components/provider-installation-section";
import { AidenClaudeProviderSettings } from "@/components/aiden-claude-provider-settings";
import { useProviderInstallation } from "@/components/provider-installation";
import {
  SettingsCard,
  SettingsDetailRow,
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "@/components/settings";
import { Alert } from "@/components/ui/alert";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { settingsStyles } from "@/styles/settings";
import { openExternalUrl } from "@/utils/open-external-url";
import {
  readDetailPresence,
  readDetailSections,
  readShownInstallation,
  type DetailPresence,
} from "./detail-sections";
import { DiagnosticSheet } from "./diagnostic-sheet";
import {
  readCatalogProviderInstallGuide,
  useProviderConfigActions,
  type ProviderEntry,
} from "./provider-config";
import { ManagedProviderModels } from "./managed-provider-models";
import { ModelSourcesSection } from "./model-sources-section";
import { ProviderModels } from "./provider-models";
import { ManagedProviderActions } from "./managed-provider-actions";
import { useModelManagementCapability } from "./model-management-capability";
import { ProviderNotice } from "./provider-notice";
import { ProviderRefreshButton, useCheckedLabel, type ProviderRefresh } from "./provider-refresh";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { ArkProviderDetail } from "./ark-provider-detail";
import {
  ArkOperationContext,
  findArkProvider,
  savedArkProviderId,
  useArkOperationScope,
  useArkProviderIdentity,
  useArkProviderSnapshot,
} from "./model-management-state";
import type { ArkConnectionResult } from "@getpaseo/protocol/ark-models";

export interface ProviderDetailState {
  provider: string;
  /** The provider's name, kept while this page removes it. */
  label: string;
  presence: DetailPresence;
  /** Config owns the provider, so Remove can delete it. */
  canRemove: (entry: ProviderEntry) => boolean;
  /** This page's Remove is running, or has succeeded and the page is closing. */
  removing: boolean;
  remove: () => void;
  deleteRequested?: boolean;
  cancelDelete?: () => void;
  onRemoved?: () => void;
  onSaved?: (result: ArkConnectionResult) => void;
  arkOperation?: ReturnType<typeof useArkOperationScope>;
}

/**
 * What a provider's detail shows and its Remove, shared by the frame's title and the body. A
 * provider this page removes leaves the host's list before the removal answers; both keep showing
 * it until the frame closes.
 */
export function useProviderDetail({
  serverId,
  provider,
  onRemoved,
}: {
  serverId: string;
  provider: string;
  /** The provider was removed; leave its detail. */
  onRemoved: () => void;
}): ProviderDetailState {
  const { entries, error } = useProvidersSnapshot(serverId);
  const connected = useHostRuntimeIsConnected(serverId);
  const supported = useModelManagementCapability(serverId);
  const { config } = useDaemonConfig(serverId);
  const [selection, setSelection] = useState({ source: provider, id: provider });
  const selectedProvider = selection.source === provider ? selection.id : provider;
  const onSaved = useCallback(
    (result: ArkConnectionResult) => {
      setSelection({ source: provider, id: savedArkProviderId(result) ?? provider });
    },
    [provider],
  );
  const [deleteRequested, setDeleteRequested] = useState(false);
  const [removing, setRemoving] = useState<ProviderEntry | null>(null);
  const canRemove = useCallback(() => supported, [supported]);
  const cancelDelete = useCallback(() => {
    setDeleteRequested(false);
    setRemoving(null);
  }, []);
  const ark = findArkProvider(config?.arkConnections ?? {}, selectedProvider);
  const arkIdentity = useArkProviderIdentity(selectedProvider, ark);
  const arkOperation = useArkOperationScope();
  // A save may replace the ID before refresh finishes and its guarded callback selects the result.
  const shownArk = useArkProviderSnapshot(selectedProvider, ark, arkOperation.active);
  const arkEntry: ProviderEntry | undefined = shownArk
    ? {
        provider: selectedProvider,
        label: shownArk.providerName ?? shownArk.id,
        enabled: true,
        status: "ready",
        models: [],
      }
    : undefined;
  const presence: DetailPresence =
    arkIdentity && config && !shownArk
      ? { kind: "missing" }
      : readDetailPresence({
          provider: selectedProvider,
          connected,
          entries,
          error,
          removing: removing ?? arkEntry ?? null,
        });
  const shown = presence.kind === "found" ? presence.entry : null;
  const label = shown?.label ?? provider;
  const handleRemove = useCallback(() => {
    if (!shown) return;
    if (supported) {
      setRemoving(shown);
      setDeleteRequested(true);
    }
  }, [shown, supported]);
  return {
    provider: selectedProvider,
    label,
    presence,
    canRemove,
    removing: removing !== null,
    remove: handleRemove,
    deleteRequested,
    cancelDelete,
    onRemoved,
    onSaved,
    arkOperation,
  };
}

/**
 * Everything about one provider, top to bottom: what is wrong, whether it runs, its installation,
 * its models, then the rare actions. The page and the sheet frame the same body.
 *
 * Refresh sits with the model list, which is what it is most often pressed for. A provider that
 * lists no models of its own keeps it under Troubleshooting.
 */
export function ProviderDetail({
  serverId,
  detail,
}: {
  serverId: string;
  detail: ProviderDetailState;
}) {
  const { provider, presence, label } = detail;
  const { refresh, isRefreshing } = useProvidersSnapshot(serverId);
  const installation = useProviderInstallation({ serverId, provider, visible: true });
  const refreshInstallation = installation.refresh;
  const { config } = useDaemonConfig(serverId);
  const ark = findArkProvider(config?.arkConnections ?? {}, provider);
  const supported = useModelManagementCapability(serverId);
  const shownArk = useArkProviderSnapshot(provider, ark, detail.arkOperation?.active);
  const Models = supported ? ManagedProviderModels : ProviderModels;
  const handleRefresh = useCallback(() => {
    void refresh([provider]);
    refreshInstallation();
  }, [provider, refresh, refreshInstallation]);
  if (shownArk && presence.kind === "found")
    return (
      <ArkOperationContext.Provider value={detail.arkOperation ?? null}>
        <ArkProviderDetail
          serverId={serverId}
          connection={shownArk}
          onSaved={detail.onSaved}
          onDeleted={detail.onRemoved}
          deleteRequested={detail.deleteRequested}
          onDeleteClosed={detail.cancelDelete}
          onDeleteOpened={detail.remove}
        />
      </ArkOperationContext.Provider>
    );
  if (presence.kind !== "found") return <AbsentProvider presence={presence} />;

  const entry = presence.entry;
  const shownInstallation = readShownInstallation({
    entry,
    installation: installation.state,
    installGuide: readCatalogProviderInstallGuide(provider),
  });
  const sections = readDetailSections(entry, shownInstallation);
  const listsModels = sections.models === "all";
  const providerRefresh: ProviderRefresh = {
    checkedAt: entry.fetchedAt,
    // The probe running again is a refresh too, whoever asked for it.
    busy: isRefreshing || installation.refreshing || entry.status === "loading",
    run: handleRefresh,
  };

  return (
    <View testID="provider-detail">
      {sections.error !== null ? <ProviderErrorAlert label={label} error={sections.error} /> : null}
      <EnabledCard serverId={serverId} entry={entry} />
      <ManagedProviderActions
        serverId={serverId}
        provider={provider}
        label={label}
        source={entry.source}
        onDeleted={detail.onRemoved}
        deleteRequested={detail.deleteRequested}
        onDeleteClosed={detail.cancelDelete}
        onDeleteOpened={detail.remove}
      />
      <AidenClaudeProviderSettings provider={provider} />
      <ProviderInstallationSection
        state={shownInstallation}
        updates={installation.updates}
        action={installation.action}
      />
      <ModelSourcesSection serverId={serverId} provider={provider} />
      {sections.models ? (
        <Models serverId={serverId} entry={entry} refresh={listsModels ? providerRefresh : null} />
      ) : null}
      <Troubleshooting
        serverId={serverId}
        entry={entry}
        refresh={listsModels ? null : providerRefresh}
      />
    </View>
  );
}

function AbsentProvider({ presence }: { presence: Exclude<DetailPresence, { kind: "found" }> }) {
  const { t } = useTranslation();
  const messages = {
    loading: t("settings.providers.loading"),
    missing: t("settings.providers.detail.notOnHost"),
    offline: t("settings.providers.unavailable"),
  };
  const message = presence.kind === "failed" ? presence.message : messages[presence.kind];
  return <ProviderNotice message={message} testID={`provider-detail-${presence.kind}`} />;
}

function ProviderErrorAlert({ label, error }: { label: string; error: string }) {
  const { t } = useTranslation();
  return (
    <View style={settingsStyles.section}>
      <Alert
        variant="error"
        title={t("settings.providers.detail.unavailableTitle", { name: label })}
        description={error || t("settings.providers.diagnostic.unknownError")}
        testID="provider-error"
      />
    </View>
  );
}

function EnabledCard({ serverId, entry }: { serverId: string; entry: ProviderEntry }) {
  const { t } = useTranslation();
  const { setEnabled, togglingProviderId } = useProviderConfigActions(serverId);
  const handleChange = useCallback(
    (enabled: boolean) => setEnabled(entry.provider, enabled),
    [entry.provider, setEnabled],
  );
  return (
    <View style={settingsStyles.section}>
      <SettingsCard>
        <SettingsSwitch
          label={t("settings.providers.detail.enabled")}
          value={entry.enabled}
          onValueChange={handleChange}
          disabled={togglingProviderId === entry.provider}
        />
      </SettingsCard>
    </View>
  );
}

function Troubleshooting({
  serverId,
  entry,
  refresh,
}: {
  serverId: string;
  entry: ProviderEntry;
  /** Null when the model list carries Refresh. */
  refresh: ProviderRefresh | null;
}) {
  const { t } = useTranslation();
  const [diagnosticOpen, setDiagnosticOpen] = useState(false);
  const openDiagnostic = useCallback(() => setDiagnosticOpen(true), []);
  const closeDiagnostic = useCallback(() => setDiagnosticOpen(false), []);
  const docsUrl = entry.docsUrl;
  const openDocs = useCallback(() => {
    if (docsUrl) void openExternalUrl(docsUrl);
  }, [docsUrl]);

  return (
    <SettingsSection title={t("settings.providers.detail.troubleshooting")}>
      <SettingsCard>
        {refresh ? <ProviderStatusRow refresh={refresh} /> : null}
        <SettingsDetailRow
          label={t("settings.providers.detail.diagnosticReport")}
          onPress={openDiagnostic}
          testID="provider-diagnostic-report"
        />
        {docsUrl ? (
          <SettingsDetailRow
            label={t("settings.providers.detail.docs")}
            onPress={openDocs}
            external
            testID="provider-docs"
          />
        ) : null}
      </SettingsCard>
      <DiagnosticSheet
        serverId={serverId}
        provider={entry.provider}
        visible={diagnosticOpen}
        onClose={closeDiagnostic}
      />
    </SettingsSection>
  );
}

function ProviderStatusRow({ refresh }: { refresh: ProviderRefresh }) {
  const { t } = useTranslation();
  const checked = useCheckedLabel(refresh);
  return (
    <SettingsRow label={t("settings.providers.detail.status")} hint={checked}>
      <ProviderRefreshButton refresh={refresh} form="labelled" />
    </SettingsRow>
  );
}
