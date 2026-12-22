import { stat } from "node:fs/promises";
import path from "node:path";
import type pino from "pino";
import type { McpServer, Skill } from "@getpaseo/protocol/messages";
import type { McpStore } from "./mcp/mcp-store.js";
import { importProviderResources } from "./shared-resource-importer.js";
import { reconcileSkillFilesFromDisk } from "./skill/skill-disk-refresh.js";
import type { SkillStore } from "./skill/skill-store.js";

export interface SharedResourceRefreshOptions {
  paseoHome: string;
  mcpStore: McpStore;
  skillStore: SkillStore;
  logger: pino.Logger;
  homeDir?: string;
  codexHome?: string;
  now?: () => number;
}

export interface SharedResourceRefreshResult {
  skills: Skill[];
  mcpServers: McpServer[];
  updatedSkills: number;
}

export async function refreshSharedResourcesFromDisk(
  options: SharedResourceRefreshOptions,
): Promise<SharedResourceRefreshResult> {
  const { paseoHome, mcpStore, skillStore, logger } = options;
  const skillReload = await skillStore.reload();
  await mcpStore.reload();
  const storeMtimeMs = await stat(path.join(paseoHome, "skills.json"))
    .then((fileStat) => fileStat.mtimeMs)
    .catch(() => 0);
  const reconciled = await reconcileSkillFilesFromDisk({
    paseoHome,
    skills: skillReload.skills,
    storeMtimeMs,
    ...(options.now ? { now: options.now } : {}),
  });
  if (reconciled.updatedSkillIds.length > 0 || skillReload.changed) {
    await skillStore.replaceAll(reconciled.skills);
  }
  await importProviderResources({
    paseoHome,
    mcpStore,
    skillStore,
    logger,
    ...(options.homeDir ? { homeDir: options.homeDir } : {}),
    ...(options.codexHome ? { codexHome: options.codexHome } : {}),
  });
  return {
    skills: await skillStore.list(),
    mcpServers: await mcpStore.list(),
    updatedSkills: reconciled.updatedSkillIds.length,
  };
}
