import type { MutableDaemonConfig } from "@getpaseo/protocol/messages";
import type { AcpProviderCatalogItem } from "@/hooks/use-acp-provider-catalog";

export interface ProviderRestorationEntry {
  restoration: true;
  id: string;
  title: string;
  description: string;
  iconSvg: null;
}
export type ProviderAddEntry = AcpProviderCatalogItem | ProviderRestorationEntry;

export function providerRestorationEntries(
  providers: MutableDaemonConfig["providers"] | undefined,
  catalog: readonly AcpProviderCatalogItem[],
): ProviderRestorationEntry[] {
  const catalogIds = new Set(catalog.map((entry) => entry.id));
  return Object.entries(providers ?? {}).flatMap(([id, config]) =>
    config.excluded && !catalogIds.has(id)
      ? [
          {
            restoration: true,
            id,
            title: typeof config.label === "string" ? config.label : id,
            description: typeof config.description === "string" ? config.description : "",
            iconSvg: null,
          },
        ]
      : [],
  );
}
