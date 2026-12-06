import { pathExists } from "./async-io.js";
import { realpath } from "node:fs/promises";
import path from "node:path";

export interface BundledPluginCatalogVersion {
  marketplaceFilePath: string;
  marketplaceId: string;
  pluginName: string;
  version: string;
}

export interface InstalledPluginVersion {
  pluginId: string;
  marketplaceId?: string;
  version: string;
}

async function canonicalPath(filePath: string): Promise<string> {
  const resolved = path.resolve(filePath);
  return (await pathExists(resolved)) ? await realpath(resolved) : resolved;
}

function canonicalName(value: string): string {
  return value.trim().toLowerCase();
}

export async function selectBundledPluginSyncs(options: {
  bundledMarketplacePaths: string[];
  catalog: BundledPluginCatalogVersion[];
  installed: InstalledPluginVersion[];
}): Promise<BundledPluginCatalogVersion[]> {
  const bundledMarketplacePaths = new Set(
    await Promise.all(options.bundledMarketplacePaths.map(canonicalPath)),
  );
  const selected: BundledPluginCatalogVersion[] = [];
  for (const catalogPlugin of options.catalog) {
    if (!bundledMarketplacePaths.has(await canonicalPath(catalogPlugin.marketplaceFilePath)))
      continue;
    const installedPlugin = options.installed.find(
      (entry) =>
        entry.marketplaceId === catalogPlugin.marketplaceId &&
        canonicalName(entry.pluginId) === canonicalName(catalogPlugin.pluginName),
    );
    // Bundled packages are small and may gain a newly declared component without an
    // immediate version bump. Re-copy every installed bundled package at daemon startup
    // so the cache cannot expose an older package shape than the marketplace catalog.
    if (installedPlugin !== undefined) selected.push(catalogPlugin);
  }
  return selected;
}
