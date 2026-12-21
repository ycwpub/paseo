import { lstat, mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type pino from "pino";
import type { Skill } from "@getpaseo/protocol/messages";
import { writePrivateFileAtomic } from "../private-files.js";
import { AsyncQueue, ensurePrivateDirectoryAsync, pathExists } from "../plugin/async-io.js";
import { copyPluginSkillSource } from "./plugin-skill-source.js";
import {
  canonicalSkillName,
  isValidSkillName,
  legacySkillsMaterializedRoot,
  paseoSkillsRoot,
  sanitizeSkillDirName,
  type SkillAgentDir,
  type SkillAgentProvider,
} from "./skill-paths.js";

export interface SkillMaterializerSyncOptions {
  /**
   * Create native provider skill roots even when there are no enabled skills.
   * This matches AionUi's Claude watcher rule: the top-level skills directory
   * should exist before an agent process starts, otherwise some providers only
   * notice new skills after a restart.
   */
  ensureNativeDirs?: boolean;
}

export interface SkillMaterializerOptions {
  paseoHome: string;
  logger: pino.Logger;
  homeDir?: string;
  codexHome?: string;
  /** Agent skill directories. Defaults to the local agents, Codex, Claude and Trae roots. */
  agentDirs?: SkillAgentDir[];
  /** Legacy test override: each directory is inferred as one agent provider root. */
  targetDirs?: string[];
  /** Publish Paseo skills into agent directories. Defaults to enabled. */
  syncToAgents?: boolean | (() => boolean);
}

interface MaterializedSkill {
  skill: Skill;
  sourceDir: string;
  linkName: string;
}

function yamlQuoted(value: string): string {
  return JSON.stringify(value);
}

function stripFrontMatter(content: string): string {
  const normalized = content.replace(/^\uFEFF/u, "");
  if (!normalized.startsWith("---")) {
    return normalized.trim();
  }
  const match = /^---\s*\r?\n[\s\S]*?\r?\n---\s*(?:\r?\n|$)/u.exec(normalized);
  if (!match) {
    return normalized.trim();
  }
  return normalized.slice(match[0].length).trim();
}

function formatSkillMarkdown(skill: Skill): string {
  const body = stripFrontMatter(skill.content ?? "");
  const description = skill.description?.trim() || "Paseo-managed skill";
  return [
    "---",
    `name: ${yamlQuoted(skill.name.trim())}`,
    `description: ${yamlQuoted(description)}`,
    "---",
    "",
    body,
    "",
  ].join("\n");
}

function pathContainsOrEquals(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function resolveSymlinkTarget(linkPath: string, rawTarget: string): string {
  return path.resolve(path.dirname(linkPath), rawTarget);
}

function inferProvider(dir: string): SkillAgentProvider {
  const normalized = dir.toLowerCase().replaceAll("\\", "/");
  if (normalized.includes("/.codex/") || normalized.endsWith("/.codex/skills")) return "codex";
  if (normalized.includes("/.claude/")) return "claude";
  if (normalized.includes("/.trae-cn/") || normalized.includes("/.trae/")) return "trae";
  return "agents";
}

function defaultAgentDirs(homeDir: string, codexHome: string): SkillAgentDir[] {
  return [
    { provider: "agents", dir: path.join(homeDir, ".agents", "skills") },
    { provider: "codex", dir: path.join(codexHome, "skills") },
    { provider: "claude", dir: path.join(homeDir, ".claude", "skills") },
    { provider: "trae", dir: path.join(homeDir, ".trae", "skills") },
    { provider: "trae", dir: path.join(homeDir, ".trae-cn", "skills") },
  ];
}

export class SkillMaterializer {
  private readonly operations = new AsyncQueue();
  private readonly logger: pino.Logger;
  private readonly warnedLinkPaths = new Set<string>();
  private readonly paseoRoot: string;
  private readonly legacyRoot: string;
  private readonly agentDirs: SkillAgentDir[];
  private readonly syncToAgents: boolean | (() => boolean);

  constructor(options: SkillMaterializerOptions) {
    this.logger = options.logger.child({ module: "skill-materializer" });
    const homeDir = options.homeDir ?? os.homedir();
    const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(homeDir, ".codex");
    this.paseoRoot = paseoSkillsRoot(options.paseoHome);
    this.legacyRoot = legacySkillsMaterializedRoot(options.paseoHome);
    this.agentDirs =
      options.agentDirs ??
      (options.targetDirs
        ? options.targetDirs.map((dir) => ({ provider: inferProvider(dir), dir }))
        : defaultAgentDirs(homeDir, codexHome));
    this.syncToAgents = options.syncToAgents ?? true;
  }

  async sync(skills: readonly Skill[], options: SkillMaterializerSyncOptions = {}): Promise<void> {
    return this.operations.run(async () => {
      const materialized = await this.materializeSkills(skills);
      await this.cleanupMaterializedSources(new Set(materialized.map((entry) => entry.sourceDir)));
      await this.syncLinksToAgentDirs(materialized, options);
      await rm(this.legacyRoot, { recursive: true, force: true });
    });
  }

  async disabledSkillPaths(
    skills: readonly Skill[],
    selectedSkillIds: readonly string[],
    provider?: string,
  ): Promise<string[]> {
    const selected = new Set(selectedSkillIds);
    const candidateDirs = this.disabledCandidateDirs(provider);
    const result: string[] = [];
    const seen = new Set<string>();
    for (const skill of skills) {
      if (selected.has(skill.id)) continue;
      const linkName = sanitizeSkillDirName(skill.name);
      let resolved: string | null = null;
      for (const dir of candidateDirs) {
        const candidate = path.join(dir, linkName, "SKILL.md");
        if (await pathExists(candidate)) {
          resolved = candidate;
          break;
        }
      }
      if (!resolved) {
        const paseoPath = path.join(this.paseoRoot, linkName, "SKILL.md");
        if (await pathExists(paseoPath)) resolved = paseoPath;
      }
      if (resolved && !seen.has(resolved)) {
        seen.add(resolved);
        result.push(resolved);
      }
    }
    return result;
  }

  private isSyncToAgentsEnabled(): boolean {
    return typeof this.syncToAgents === "function"
      ? this.syncToAgents()
      : this.syncToAgents !== false;
  }

  private isPaseoManagedTarget(target: string): boolean {
    return (
      pathContainsOrEquals(this.paseoRoot, target) || pathContainsOrEquals(this.legacyRoot, target)
    );
  }

  private publishCandidateDirs(): SkillAgentDir[] {
    const hasAgentsDir = this.agentDirs.some((entry) => entry.provider === "agents");
    return this.agentDirs.filter((entry) => entry.provider !== "codex" || !hasAgentsDir);
  }

  private disabledCandidateDirs(provider?: string): string[] {
    const normalized = (provider ?? "").toLowerCase();
    const allDirs = this.agentDirs.map((entry) => entry.dir);
    if (normalized.includes("codex")) {
      const codexDirs = this.agentDirs
        .filter((entry) => entry.provider === "codex" || entry.provider === "agents")
        .map((entry) => entry.dir);
      return codexDirs.length > 0 ? codexDirs : allDirs;
    }
    if (normalized.includes("claude")) {
      const claudeDirs = this.agentDirs
        .filter((entry) => entry.provider === "claude")
        .map((entry) => entry.dir);
      return claudeDirs.length > 0 ? claudeDirs : allDirs;
    }
    if (normalized.includes("trae")) {
      const traeDirs = this.agentDirs
        .filter((entry) => entry.provider === "trae")
        .map((entry) => entry.dir);
      return traeDirs.length > 0 ? traeDirs : allDirs;
    }
    return allDirs;
  }

  private async syncLinksToAgentDirs(
    materialized: readonly MaterializedSkill[],
    options: SkillMaterializerSyncOptions,
  ): Promise<void> {
    const syncEnabled = this.isSyncToAgentsEnabled();
    const enabledEntries = syncEnabled ? materialized.filter((entry) => entry.skill.enabled) : [];
    const desiredByDir = new Map<string, Set<string>>();
    const entryByLinkPath = new Map<string, MaterializedSkill>();
    for (const agentDir of this.agentDirs) {
      desiredByDir.set(agentDir.dir, new Set());
    }

    const codexDir = this.agentDirs.find((entry) => entry.provider === "codex")?.dir;
    for (const entry of enabledEntries) {
      for (const agentDir of this.publishCandidateDirs()) {
        if (await this.hasNativeEntry(agentDir.dir, entry.linkName)) continue;
        if (
          agentDir.provider === "agents" &&
          codexDir &&
          (await this.hasNativeEntry(codexDir, entry.linkName))
        ) {
          continue;
        }
        const linkPath = path.join(agentDir.dir, entry.linkName);
        desiredByDir.get(agentDir.dir)?.add(linkPath);
        entryByLinkPath.set(linkPath, entry);
      }
    }

    const shouldEnsureDirs =
      options.ensureNativeDirs === true || (syncEnabled && enabledEntries.length > 0);
    for (const agentDir of this.agentDirs) {
      const desired = desiredByDir.get(agentDir.dir) ?? new Set<string>();
      if (shouldEnsureDirs) {
        await mkdir(agentDir.dir, { recursive: true });
      }
      for (const linkPath of desired) {
        const entry = entryByLinkPath.get(linkPath);
        if (entry) {
          await this.ensureSymlink(linkPath, entry.sourceDir, entry.skill.name);
        }
      }
      await this.cleanupProviderLinks(desired, agentDir.dir);
    }
  }

  private async hasNativeEntry(dir: string, linkName: string): Promise<boolean> {
    const entryPath = path.join(dir, linkName);
    try {
      const stats = await lstat(entryPath);
      if (!stats.isSymbolicLink()) return true;
      const target = resolveSymlinkTarget(entryPath, await readlink(entryPath));
      return !this.isPaseoManagedTarget(target);
    } catch (error) {
      return (error as NodeJS.ErrnoException).code !== "ENOENT";
    }
  }

  private async materializeSkills(skills: readonly Skill[]): Promise<MaterializedSkill[]> {
    await ensurePrivateDirectoryAsync(this.paseoRoot);
    const seenNames = new Set<string>();
    const result: MaterializedSkill[] = [];

    for (const skill of skills) {
      const name = skill.name.trim();
      const canonical = canonicalSkillName(name);
      if (!isValidSkillName(name) || !skill.content?.trim() || seenNames.has(canonical)) {
        continue;
      }
      seenNames.add(canonical);

      const linkName = sanitizeSkillDirName(name);
      const sourceDir = path.join(this.paseoRoot, linkName);
      if (!(await copyPluginSkillSource(skill, sourceDir))) {
        await ensurePrivateDirectoryAsync(sourceDir);
      }
      await writePrivateFileAtomic(path.join(sourceDir, "SKILL.md"), formatSkillMarkdown(skill));
      result.push({ skill, sourceDir, linkName });
    }

    return result;
  }

  private warnLinkOnce(linkPath: string, fields: Record<string, unknown>, message: string): void {
    if (this.warnedLinkPaths.has(linkPath)) return;
    if (this.warnedLinkPaths.size >= 4096) this.warnedLinkPaths.clear();
    this.warnedLinkPaths.add(linkPath);
    this.logger.warn(fields, message);
  }

  private async ensureSymlink(
    linkPath: string,
    sourceDir: string,
    skillName: string,
  ): Promise<void> {
    try {
      const stats = await lstat(linkPath);
      if (stats.isSymbolicLink()) {
        const existingTarget = resolveSymlinkTarget(linkPath, await readlink(linkPath));
        if (existingTarget === sourceDir) {
          return;
        }
        if (this.isPaseoManagedTarget(existingTarget)) {
          await rm(linkPath, { force: true });
        } else {
          this.warnLinkOnce(
            linkPath,
            { linkPath, existingTarget, skillName },
            "Skipping skill symlink because a non-Paseo symlink already exists",
          );
          return;
        }
      } else {
        this.warnLinkOnce(
          linkPath,
          { linkPath, skillName },
          "Skipping skill symlink because a non-symlink entry already exists",
        );
        return;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }

    await symlink(sourceDir, linkPath, process.platform === "win32" ? "junction" : "dir");
  }

  private async cleanupMaterializedSources(desiredSourceDirs: ReadonlySet<string>): Promise<void> {
    if (!(await pathExists(this.paseoRoot))) return;
    for (const entry of await readdir(this.paseoRoot, { withFileTypes: true })) {
      const entryPath = path.join(this.paseoRoot, entry.name);
      if (desiredSourceDirs.has(entryPath)) continue;
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        await rm(entryPath, { recursive: true, force: true });
      }
    }
  }

  private async cleanupProviderLinks(
    desiredLinkPaths: ReadonlySet<string>,
    targetDir: string,
  ): Promise<void> {
    if (!(await pathExists(targetDir))) return;
    for (const entry of await readdir(targetDir, { withFileTypes: true })) {
      const linkPath = path.join(targetDir, entry.name);
      if (desiredLinkPaths.has(linkPath) || !entry.isSymbolicLink()) continue;
      let target: string;
      try {
        target = resolveSymlinkTarget(linkPath, await readlink(linkPath));
      } catch {
        continue;
      }
      if (this.isPaseoManagedTarget(target)) {
        await rm(linkPath, { force: true });
      }
    }
  }
}
