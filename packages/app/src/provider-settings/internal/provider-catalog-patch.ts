import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import { buildAcpProviderConfigPatch } from "@/hooks/use-acp-provider-catalog";
import type { HostFeatureName } from "@/runtime/host-features";
import type { ProviderAddEntry } from "./provider-restoration";

export function buildCatalogProviderPatch(
  entry: ProviderAddEntry,
  hostSupports: (feature: HostFeatureName) => boolean,
  current?: MutableDaemonConfig["providers"][string],
): MutableDaemonConfigPatch {
  if ("restoration" in entry) {
    if (!hostSupports("modelProviderManagement") || !current) {
      throw new Error("The saved provider is unavailable; reload and retry.");
    }
    return { providers: { [entry.id]: { enabled: true, excluded: false } } };
  }
  const patch = buildAcpProviderConfigPatch(entry, hostSupports);
  if (!hostSupports("modelProviderManagement")) return patch;
  // A tombstone retains the user's command, models and labels; catalog defaults are for first adds.
  return {
    providers: {
      [entry.id]: {
        ...(current ? {} : patch.providers?.[entry.id]),
        enabled: true,
        excluded: false,
      },
    },
  };
}
