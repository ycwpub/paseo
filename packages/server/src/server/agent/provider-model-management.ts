import type { ProviderModelManagement } from "@getpaseo/protocol/provider-model-management";
import type { AgentModelDefinition } from "./agent-sdk-types.js";

const selectableSnapshots = new WeakMap<object, object>();

export function selectableProviderSnapshot<
  T extends { records: readonly { entry: { provider: string } }[] },
>(snapshot: T, overrides: Record<string, ProviderModelManagement> | undefined): T {
  const previous = selectableSnapshots.get(snapshot);
  if (previous) return previous as T;
  // Freeze visibility with the snapshot so live migrations publish alias removals.
  const selectable = {
    ...snapshot,
    records: snapshot.records.filter(
      ({ entry }) => overrides?.[entry.provider]?.selectable !== false,
    ),
  };
  selectableSnapshots.set(snapshot, selectable);
  return selectable;
}

export function selectableProviderEntries<T extends { provider: string }>(
  entries: T[],
  overrides: Record<string, ProviderModelManagement> | undefined,
): T[] {
  return entries.filter((entry) => overrides?.[entry.provider]?.selectable !== false);
}

export function filterProviderModels<T extends { id: string }>(
  models: T[],
  management: ProviderModelManagement | undefined,
): T[] {
  const excluded = new Set(management?.excludedModels);
  return models.filter((model) => !excluded.has(model.id));
}

/** Display overlays and tombstones never rewrite the model's execution identity. */
export function applyProviderModelManagement(
  models: AgentModelDefinition[],
  management: ProviderModelManagement | undefined,
): AgentModelDefinition[] {
  const seen = new Set<string>();
  const labels = new Map(Object.entries(management?.modelLabels ?? {}));
  return filterProviderModels(models, management).flatMap((model) => {
    if (seen.has(model.id)) return [];
    seen.add(model.id);
    const label = labels.get(model.id);
    return [label === undefined ? model : { ...model, label }];
  });
}
