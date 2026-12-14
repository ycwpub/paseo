import type { MutableDaemonConfig, MutableDaemonConfigPatch } from "@getpaseo/protocol/messages";

// Resolve only inside the store's mutation queue, before runtime and persistence merges.
export function resolveProviderModelManagementPatch(
  current: MutableDaemonConfig["providers"],
  providers: MutableDaemonConfigPatch["providers"],
): MutableDaemonConfig["providers"] | undefined {
  if (providers === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(providers).map(([id, submitted]) => {
      const { addExcludedModels, removeExcludedModels, addAdditionalModels, ...patch } = submitted;
      const existing = Object.hasOwn(current, id) ? current[id] : undefined;
      if (addExcludedModels !== undefined || removeExcludedModels !== undefined) {
        const excluded = new Set(patch.excludedModels ?? existing?.excludedModels ?? []);
        for (const modelId of addExcludedModels ?? []) excluded.add(modelId);
        // Removal wins when the same ID occurs in both operations in one patch.
        for (const modelId of removeExcludedModels ?? []) excluded.delete(modelId);
        patch.excludedModels = [...excluded];
      }
      if (addAdditionalModels !== undefined) {
        const additional = patch.additionalModels ?? existing?.additionalModels ?? [];
        const known = new Set([
          ...(patch.models ?? existing?.models ?? []).map((model) => model.id),
          ...additional.map((model) => model.id),
        ]);
        const additions = addAdditionalModels.filter((model) => {
          if (known.has(model.id)) return false;
          known.add(model.id);
          return true;
        });
        // Readd is insert-only: retain the latest configured metadata for an existing ID.
        if (additions.length > 0) patch.additionalModels = [...additional, ...additions];
      }
      return [id, patch];
    }),
  );
}
