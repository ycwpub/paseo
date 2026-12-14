import { useCallback, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "react-native";
import { useToast } from "@/contexts/toast-api-context";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { getAcpProviderCatalog } from "@/hooks/use-acp-provider-catalog";
import type { ProviderAddEntry } from "./provider-restoration";
import { useProvidersSnapshot } from "@/hooks/use-providers-snapshot";
import { selectHostFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";
import { buildCatalogProviderPatch } from "./provider-catalog-patch";
export { buildCatalogProviderPatch } from "./provider-catalog-patch";

export type ProviderEntry = NonNullable<ReturnType<typeof useProvidersSnapshot>["entries"]>[number];

export function readCatalogProviderInstallGuide(provider: string): string | null {
  return getAcpProviderCatalog().find((entry) => entry.id === provider)?.installLink ?? null;
}

export interface ProviderConfigActions {
  /** The provider whose Enabled switch is being saved. */
  togglingProviderId: string | null;
  setEnabled: (providerId: string, enabled: boolean) => void;
  /** The catalog provider being written to config. */
  addingProviderId: string | null;
  /** Writes a catalog provider to config and probes it; resolves true once it is listed. */
  add: (entry: ProviderAddEntry) => Promise<boolean>;
}

/** Writes a provider's Enabled flag, adds catalog providers and removes config-owned ones. */
export function useProviderConfigActions(serverId: string): ProviderConfigActions {
  const { t } = useTranslation();
  const toast = useToast();
  const { config, patchConfig } = useDaemonConfig(serverId);
  const { refresh } = useProvidersSnapshot(serverId);
  const [togglingProviderId, setTogglingProviderId] = useState<string | null>(null);
  const [addingProviderId, setAddingProviderId] = useState<string | null>(null);
  const addingRef = useRef<string | null>(null);

  const setEnabled = useCallback(
    (providerId: string, enabled: boolean) => {
      setTogglingProviderId(providerId);
      void patchConfig({ providers: { [providerId]: { enabled } } })
        .catch((error: unknown) => {
          Alert.alert(
            t("settings.providers.updateErrorTitle"),
            error instanceof Error ? error.message : String(error),
          );
        })
        .finally(() => {
          setTogglingProviderId((current) => (current === providerId ? null : current));
        });
    },
    [patchConfig, t],
  );

  const add = useCallback(
    async (entry: ProviderAddEntry) => {
      if (addingRef.current) return false;
      addingRef.current = entry.id;
      setAddingProviderId(entry.id);
      try {
        await patchConfig(
          buildCatalogProviderPatch(
            entry,
            (feature) => selectHostFeature(useSessionStore.getState(), serverId, feature),
            config?.providers?.[entry.id],
          ),
        );
        await refresh([entry.id]);
        return true;
      } catch {
        toast.error(t("modelManagement.errors.failed"));
        return false;
      } finally {
        if (addingRef.current === entry.id) addingRef.current = null;
        setAddingProviderId((current) => (current === entry.id ? null : current));
      }
    },
    [config, patchConfig, refresh, serverId, t, toast],
  );

  return {
    togglingProviderId,
    setEnabled,
    addingProviderId,
    add,
  };
}
