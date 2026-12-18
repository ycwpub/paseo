/**
 * Single-hop model alias resolution. Chained aliases are intentionally not followed:
 * a map whose target is itself an alias resolves to the target only, so cycles cannot loop.
 */
export function resolveModelAlias(
  modelId: string | null | undefined,
  aliases: Record<string, string> | undefined,
  knownModelIds?: ReadonlySet<string>,
): string | undefined {
  if (!modelId) return modelId ?? undefined;
  if (!aliases || !Object.hasOwn(aliases, modelId)) return modelId;
  const target = aliases[modelId];
  if (!target || !knownModelIds || knownModelIds.has(target)) return target;
  // Target missing from the known catalog: keep the old ID instead of silently switching.
  return modelId;
}

export function createModelAliasResolver(
  aliases: Record<string, string> | undefined,
  getKnownModelIds?: () => ReadonlySet<string> | undefined,
): (modelId: string | null | undefined) => string | undefined {
  if (!aliases || Object.keys(aliases).length === 0) {
    return (modelId) => modelId ?? undefined;
  }
  return (modelId) => resolveModelAlias(modelId, aliases, getKnownModelIds?.());
}
