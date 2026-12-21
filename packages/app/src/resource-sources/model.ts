import type {
  PluginMarketplaceSummary,
  PluginSummary,
  PluginUpdatePreview,
  PluginUpdateProposal,
} from "@getpaseo/protocol/messages";

export type ResourceSourceKind = "skills" | "tools";
export type ResourceSourceResourceType = "skill" | "mcp" | "runtime";

export type ResourceDownloadSource =
  | { type: "plugin-registry" }
  | { type: "plugin-marketplace"; marketplaceId: string };

export interface ResourceSourceUpdateItem {
  id: string;
  kind: ResourceSourceKind;
  pluginId: string;
  pluginDisplayName: string;
  resourceType: ResourceSourceResourceType;
  resourceName: string;
  currentLabel?: string;
  targetLabel: string;
  targetKind: "managed" | "marketplace";
  proposal?: PluginUpdateProposal;
  marketplaceId?: string;
  marketplaceEntryName?: string;
}

export interface ResourceSourceUpdateGroup {
  pluginId: string;
  pluginDisplayName: string;
  targetKind: "managed" | "marketplace";
  proposals: PluginUpdateProposal[];
  marketplaceId?: string;
  marketplaceEntryName?: string;
}

export interface ResourceSourceOption {
  value: string;
  label: string;
}

export const DEFAULT_RESOURCE_SOURCE_KEY = "plugin-registry";
const MARKETPLACE_SOURCE_PREFIX = "plugin-marketplace:";

export function resourceSourceKey(source: ResourceDownloadSource): string {
  return source.type === "plugin-registry"
    ? DEFAULT_RESOURCE_SOURCE_KEY
    : `${MARKETPLACE_SOURCE_PREFIX}${source.marketplaceId}`;
}

export function parseResourceSourceKey(key: string): ResourceDownloadSource {
  if (key.startsWith(MARKETPLACE_SOURCE_PREFIX)) {
    const marketplaceId = key.slice(MARKETPLACE_SOURCE_PREFIX.length);
    if (marketplaceId) return { type: "plugin-marketplace", marketplaceId };
  }
  return { type: "plugin-registry" };
}

export function buildResourceSourceOptions(
  marketplaces: readonly PluginMarketplaceSummary[],
  labels: { registry: string; marketplace(name: string): string },
): ResourceSourceOption[] {
  return [
    { value: DEFAULT_RESOURCE_SOURCE_KEY, label: labels.registry },
    ...marketplaces.map((marketplace) => ({
      value: resourceSourceKey({
        type: "plugin-marketplace",
        marketplaceId: marketplace.id,
      }),
      label: labels.marketplace(marketplace.displayName || marketplace.name),
    })),
  ];
}

function marketplaceEntryName(plugin: PluginSummary): string {
  const prefix = plugin.marketplaceId ? `${plugin.marketplaceId}:` : "";
  if (plugin.marketplaceId && plugin.id.startsWith(prefix)) {
    return plugin.id.slice(prefix.length);
  }
  return plugin.name;
}

function shortRevision(revision: string | undefined): string | undefined {
  if (!revision) return undefined;
  return /^[0-9a-f]{40,64}$/.test(revision) ? revision.slice(0, 7) : revision;
}

function previewTargetLabel(preview: PluginUpdatePreview): string {
  if (preview.target?.kind === "npm") return `v${preview.target.version}`;
  if (preview.target?.kind === "git") {
    return shortRevision(preview.target.commit) ?? preview.target.commit;
  }
  return "";
}

function resourceEntriesForPlugin(
  kind: ResourceSourceKind,
  plugin: PluginSummary | undefined,
): Array<{ resourceType: ResourceSourceResourceType; resourceName: string }> {
  if (!plugin) return [];
  if (kind === "skills") {
    return plugin.skills.map((name) => ({ resourceType: "skill", resourceName: name }));
  }
  const entries: Array<{ resourceType: ResourceSourceResourceType; resourceName: string }> =
    plugin.mcpServers.map((name) => ({ resourceType: "mcp", resourceName: name }));
  if (plugin.runtime && entries.length === 0) {
    entries.push({ resourceType: "runtime", resourceName: plugin.displayName });
  }
  return entries;
}

/**
 * Pending updates for the resources a download source provides. Registry sources use managed
 * plugin update previews; marketplace sources use catalog entries whose version differs from the
 * installed package.
 */
export function resolveResourceSourceUpdates(input: {
  kind: ResourceSourceKind;
  source: ResourceDownloadSource;
  plugins: readonly PluginSummary[];
  previews: readonly PluginUpdatePreview[];
}): ResourceSourceUpdateItem[] {
  const { kind, source, plugins, previews } = input;
  const byId = new Map<string, PluginSummary>();
  for (const plugin of plugins) {
    byId.set(plugin.id, plugin);
    if (plugin.pluginId) byId.set(plugin.pluginId, plugin);
    if (plugin.name) byId.set(plugin.name, plugin);
  }

  const items: ResourceSourceUpdateItem[] = [];
  if (source.type === "plugin-registry") {
    for (const preview of previews) {
      if (preview.outcome !== "update" || !preview.proposal) continue;
      const plugin = byId.get(preview.id);
      const pluginDisplayName = plugin?.displayName ?? preview.id;
      const targetLabel = previewTargetLabel(preview);
      const currentLabel = shortRevision(preview.current?.currentRevision);
      for (const entry of resourceEntriesForPlugin(kind, plugin)) {
        items.push({
          id: `${preview.id}:${entry.resourceType}:${entry.resourceName}`,
          kind,
          pluginId: preview.id,
          pluginDisplayName,
          resourceType: entry.resourceType,
          resourceName: entry.resourceName,
          ...(currentLabel ? { currentLabel } : {}),
          targetLabel,
          targetKind: "managed",
          proposal: preview.proposal,
        });
      }
    }
  } else {
    for (const plugin of plugins) {
      if (!plugin.installed || !plugin.updateAvailable) continue;
      if (plugin.marketplaceId !== source.marketplaceId) continue;
      const pluginId = plugin.pluginId ?? plugin.name;
      const entryName = marketplaceEntryName(plugin);
      for (const entry of resourceEntriesForPlugin(kind, plugin)) {
        items.push({
          id: `${pluginId}:${entry.resourceType}:${entry.resourceName}`,
          kind,
          pluginId,
          pluginDisplayName: plugin.displayName,
          resourceType: entry.resourceType,
          resourceName: entry.resourceName,
          targetLabel: `v${plugin.version}`,
          targetKind: "marketplace",
          marketplaceId: source.marketplaceId,
          marketplaceEntryName: entryName,
        });
      }
    }
  }

  return items.sort(
    (left, right) =>
      left.pluginDisplayName.localeCompare(right.pluginDisplayName) ||
      left.resourceName.localeCompare(right.resourceName),
  );
}

/** One update run per plugin, because updating a plugin refreshes every resource it provides. */
export function groupResourceSourceUpdates(
  items: readonly ResourceSourceUpdateItem[],
): ResourceSourceUpdateGroup[] {
  const groups = new Map<string, ResourceSourceUpdateGroup>();
  for (const item of items) {
    const key = `${item.targetKind}:${item.pluginId}:${item.marketplaceId ?? ""}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        pluginId: item.pluginId,
        pluginDisplayName: item.pluginDisplayName,
        targetKind: item.targetKind,
        proposals: [],
        ...(item.marketplaceId ? { marketplaceId: item.marketplaceId } : {}),
        ...(item.marketplaceEntryName ? { marketplaceEntryName: item.marketplaceEntryName } : {}),
      };
      groups.set(key, group);
    }
    if (item.proposal && !group.proposals.some((proposal) => proposal.id === item.proposal?.id)) {
      group.proposals.push(item.proposal);
    }
  }
  return Array.from(groups.values());
}
