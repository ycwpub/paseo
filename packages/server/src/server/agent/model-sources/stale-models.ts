import type { MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";

type ProviderModelPatch = NonNullable<MutableDaemonConfigPatch["providers"]>[string];

export function configuredModelIds(override: ProviderOverride | undefined): string[] {
  return (override?.models ?? []).map((model) => model.id);
}

function protectedModelIds(override: ProviderOverride | undefined): Set<string> {
  // Alias targets may be manually configured models; removing them would silently break aliases.
  return new Set(Object.values(override?.modelAliases ?? {}));
}

export function staleConfiguredModelIds(
  override: ProviderOverride | undefined,
  sourceModelIds: ReadonlySet<string>,
): string[] {
  const protectedIds = protectedModelIds(override);
  return configuredModelIds(override).filter(
    (id) => !sourceModelIds.has(id) && !protectedIds.has(id),
  );
}

export function buildPruneStaleModelsPatch(
  override: ProviderOverride | undefined,
  sourceModelIds: ReadonlySet<string>,
): { patch: ProviderModelPatch; removed: string[] } | null {
  const removed = staleConfiguredModelIds(override, sourceModelIds);
  if (removed.length === 0) return null;
  const removedIds = new Set(removed);
  const patch: ProviderModelPatch = {
    models: (override?.models ?? []).filter((model) => !removedIds.has(model.id)),
  };
  if (override?.modelLabels) {
    patch.modelLabels = Object.fromEntries(
      Object.entries(override.modelLabels).filter(([id]) => !removedIds.has(id)),
    );
  }
  if (override?.shownModels) {
    patch.shownModels = override.shownModels.filter((id) => !removedIds.has(id));
  }
  return { patch, removed };
}
