import { useCallback, useState } from "react";
import type { MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { ACP_PROVIDER_CATALOG, type AcpProviderCatalogEntry } from "@/data/acp-provider-catalog";
import type { HostFeatureName } from "@/runtime/host-features";
import {
  AIDEN_ACP_PROVIDER_CATALOG,
  type AidenAcpProviderCatalogEntry,
} from "@/data/aiden-acp-provider-catalog";

export type AcpProviderCatalogItem = AcpProviderCatalogEntry | AidenAcpProviderCatalogEntry;

const PROVIDER_CATALOG: readonly AcpProviderCatalogItem[] = [
  ...AIDEN_ACP_PROVIDER_CATALOG,
  ...ACP_PROVIDER_CATALOG,
];

export function getAcpProviderCatalog(): readonly AcpProviderCatalogItem[] {
  return PROVIDER_CATALOG;
}

/** The catalog's install guide for a provider added from it, or null for any other provider. */
export function readAcpProviderInstallGuide(provider: string): string | null {
  return PROVIDER_CATALOG.find((entry) => entry.id === provider)?.installLink ?? null;
}

export function buildAcpProviderConfigPatch(
  entry: AcpProviderCatalogItem,
  hostSupports: (feature: HostFeatureName) => boolean = () => false,
): MutableDaemonConfigPatch {
  if ("bundledProvider" in entry && entry.bundledProvider) {
    const feature = entry.bundledProvider.hostFeature;
    if (hostSupports(feature)) {
      return { providers: { [entry.id]: { enabled: true } } };
    }
    // Older hosts use the ACP adapters only for the providers that predate bundled support.
    if (feature !== "gooseProvider" && feature !== "hermesProvider") {
      throw new Error(`Update the host to add ${entry.title}.`);
    }
  }
  return {
    providers: {
      [entry.id]: {
        extends: "extends" in entry ? entry.extends : "acp",
        label: entry.title,
        description: entry.description,
        command: [...entry.command],
        env: entry.env ? { ...entry.env } : {},
        ...(entry.params ? { params: { ...entry.params } } : {}),
      },
    },
  };
}

export function useAcpProviderCatalog() {
  const [entries] = useState<readonly AcpProviderCatalogItem[]>(PROVIDER_CATALOG);

  const refetch = useCallback(async () => entries, [entries]);

  return { entries, loading: false, error: null, refetch };
}
