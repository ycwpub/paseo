import { readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { defaultAggregatorConfig, validateAggregatorConfig } from "./routing.js";
import { makeId } from "./routing.js";
import type { AggregatorConfig } from "@getpaseo/protocol/model-aggregator";
import type { SecretMap } from "./store.js";

export function legacyAggregatorDirectory(userHome = os.homedir()): string {
  return process.env.AGGREGATOR_LEGACY_DIR ?? path.join(userHome, ".codex-model-aggregator");
}

interface ArkModelEntry {
  alias?: string;
  model?: string;
  endpoint?: string;
  name?: string;
}

function normalizeArkModels(raw: unknown): ArkModelEntry[] {
  const list = Array.isArray(raw) ? raw : (raw as { models?: unknown })?.models;
  if (!Array.isArray(list)) return [];
  return list
    .map((entry): ArkModelEntry => {
      if (typeof entry === "string") return { alias: `ark/${entry}`, model: entry };
      const item = entry as ArkModelEntry;
      const model = item.model ?? item.endpoint;
      return { alias: item.alias ?? (model ? `ark/${model}` : undefined), model, name: item.name };
    })
    .filter((entry) => Boolean(entry.model));
}

export interface LegacyImport {
  config: AggregatorConfig;
  secrets: SecretMap;
  sourceDirectory: string;
  modelCount: number;
}

/**
 * Read the standalone ~/.codex-model-aggregator snapshot and project it into a
 * Paseo aggregator config. Credentials are returned separately so the caller can
 * store them in the private secrets file; they are never placed in the config.
 */
export async function buildLegacyImport(userHome = os.homedir()): Promise<LegacyImport> {
  const sourceDirectory = legacyAggregatorDirectory(userHome);
  const config = defaultAggregatorConfig(8791);

  let entries: ArkModelEntry[] = [];
  try {
    const raw = JSON.parse(await readFile(path.join(sourceDirectory, "ark-models.json"), "utf8"));
    entries = normalizeArkModels(raw);
  } catch {
    entries = [];
  }

  const secrets: SecretMap = {};
  try {
    const key = (await readFile(path.join(sourceDirectory, "ark.key"), "utf8")).trim();
    if (key) secrets.ark = key;
  } catch {
    /* key optional: target may use another auth mode */
  }

  // Replace the single generic ark/ prefix alias with concrete per-model routes
  // when the legacy catalog provides explicit mappings.
  const routes = config.routes.filter((route) => route.id !== "route_ark_alias");
  if (entries.length > 0) {
    const aliasRoutes = entries.slice(0, 100).map((entry, index) => {
      const alias = entry.alias ?? `ark/${entry.model}`;
      return {
        id: makeId("route_import"),
        name: entry.name ? `方舟 ${entry.name}` : `方舟别名 ${alias}`,
        enabled: true,
        match: "exact" as const,
        pattern: alias,
        priority: 70 - index,
        targetId: "ark",
        modelOverride: entry.model,
      };
    });
    routes.push(...aliasRoutes);
  }

  const normalized = validateAggregatorConfig({ ...config, routes });
  return { config: normalized, secrets, sourceDirectory, modelCount: entries.length };
}
