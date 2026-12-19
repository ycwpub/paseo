import { lstat, mkdir, readdir, readlink, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type pino from "pino";
import type { Skill } from "@getpaseo/protocol/messages";
import { writePrivateFileAtomic } from "../private-files.js";
import { AsyncQueue, ensurePrivateDirectoryAsync, pathExists } from "../plugin/async-io.js";
import { copyPluginSkillSource } from "./plugin-skill-source.js";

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
  targetDirs?: string[];
}

interface MaterializedSkill {
  skill: Skill;
  sourceDir: string;
  linkName: string;
}

function canonicalSkillName(name: string): string {
  return name.trim().toLowerCase();
}

function isValidSkillName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length > 0 && !/[\s/]/u.test(trimmed);
}

function sanitizePathSegment(value: string): string {
  const sanitized = value
    .trim()
    .replace(/[^\w.-]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);
  return sanitized || "skill";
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

function pathContains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

function resolveSymlinkTarget(linkPath: string, rawTarget: string): string {
  return path.resolve(path.dirname(linkPath), rawTarget);
}

export class SkillMaterializer {
  private readonly operations = new AsyncQueue();
  private readonly logger: pino.Logger;
  private readonly warnedLinkPaths = new Set<string>();
  private readonly sourceRoot: string;
  private readonly targetDirs: string[];

  constructor(options: SkillMaterializerOptions) {
    this.logger = options.logger.child({ module: "skill-materializer" });
    const homeDir = options.homeDir ?? os.homedir();
    const codexHome = options.codexHome ?? process.env.CODEX_HOME ?? path.join(homeDir, ".codex");
    this.sourceRoot = path.join(options.paseoHome, "skills-materialized");
    this.targetDirs = options.targetDirs ?? [
      path.join(homeDir, ".agents", "skills"),
      path.join(codexHome, "skills"),
      path.join(homeDir, ".claude", "skills"),
      path.join(homeDir, ".trae", "skills"),
    ];
  }

  async sync(skills: readonly Skill[], options: SkillMaterializerSyncOptions = {}): Promise<void> {
    return this.operations.run(async () => {
      const materialized = await this.materializeEnabledSkills(skills);
      await this.cleanupMaterializedSources(new Set(materialized.map((entry) => entry.sourceDir)));
      await this.syncLinksToTargetDirs(materialized, this.targetDirs, options);
    });
  }

  async syncForWorkspace(
    cwd: string,
    skills: readonly Skill[],
    selectedSkillIds: readonly string[],
    options: SkillMaterializerSyncOptions = {},
  ): Promise<void> {
    return this.operations.run(async () => {
      const selected = new Set(selectedSkillIds);
      const materialized = (await this.materializeEnabledSkills(skills)).filter((entry) =>
        selected.has(entry.skill.id),
      );
      await this.syncLinksToTargetDirs(materialized, this.workspaceTargetDirs(cwd), {
        ...options,
        ensureNativeDirs: true,
      });
    });
  }

  async disabledSkillPaths(
    skills: readonly Skill[],
    selectedSkillIds: readonly string[],
  ): Promise<string[]> {
    const selected = new Set(selectedSkillIds);
    const materialized = await this.materializeEnabledSkills(skills);
    return materialized
      .filter((entry) => !selected.has(entry.skill.id))
      .map((entry) => path.join(entry.sourceDir, "SKILL.md"));
  }

  private async syncLinksToTargetDirs(
    materialized: readonly MaterializedSkill[],
    targetDirs: readonly string[],
    options: SkillMaterializerSyncOptions = {},
  ): Promise<void> {
    const shouldEnsureTargetDirs = options.ensureNativeDirs === true || materialized.length > 0;
    if (!shouldEnsureTargetDirs) {
      for (const targetDir of targetDirs) {
        await this.cleanupProviderLinks(new Set(), targetDir);
      }
      return;
    }

    for (const targetDir of targetDirs) {
      await mkdir(targetDir, { recursive: true });
      const desiredLinkPaths = new Set<string>();
      for (const entry of materialized) {
        const linkPath = path.join(targetDir, entry.linkName);
        desiredLinkPaths.add(linkPath);
        await this.ensureSymlink(linkPath, entry.sourceDir, entry.skill.name);
      }
      await this.cleanupProviderLinks(desiredLinkPaths, targetDir);
    }
  }

  private workspaceTargetDirs(cwd: string): string[] {
    return [
      path.join(cwd, ".agents", "skills"),
      path.join(cwd, ".codex", "skills"),
      path.join(cwd, ".claude", "skills"),
      path.join(cwd, ".trae", "skills"),
    ];
  }

  private async materializeEnabledSkills(skills: readonly Skill[]): Promise<MaterializedSkill[]> {
    await ensurePrivateDirectoryAsync(this.sourceRoot);
    const seenNames = new Set<string>();
    const result: MaterializedSkill[] = [];

    for (const skill of skills) {
      const name = skill.name.trim();
      const canonical = canonicalSkillName(name);
      if (
        !skill.enabled ||
        !isValidSkillName(name) ||
        !skill.content?.trim() ||
        seenNames.has(canonical)
      ) {
        continue;
      }
      seenNames.add(canonical);

      const linkName = sanitizePathSegment(name);
      const sourceDir = path.join(this.sourceRoot, `${linkName}-${skill.id}`);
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
        if (pathContains(this.sourceRoot, existingTarget)) {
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
    if (!(await pathExists(this.sourceRoot))) return;
    for (const entry of await readdir(this.sourceRoot, { withFileTypes: true })) {
      const entryPath = path.join(this.sourceRoot, entry.name);
      if (desiredSourceDirs.has(entryPath)) continue;
      if (entry.isDirectory() || entry.isSymbolicLink()) {
        await rm(entryPath, { recursive: true, force: true });
      }
    }
  }

  private async cleanupProviderLinks(
    desiredLinkPaths: ReadonlySet<string>,
    targetDir?: string,
  ): Promise<void> {
    const dirs = targetDir ? [targetDir] : this.targetDirs;
    for (const dir of dirs) {
      if (!(await pathExists(dir))) continue;
      for (const entry of await readdir(dir, { withFileTypes: true })) {
        const linkPath = path.join(dir, entry.name);
        if (desiredLinkPaths.has(linkPath) || !entry.isSymbolicLink()) continue;
        let target: string;
        try {
          target = resolveSymlinkTarget(linkPath, await readlink(linkPath));
        } catch {
          continue;
        }
        if (target === this.sourceRoot || pathContains(this.sourceRoot, target)) {
          await rm(linkPath, { force: true });
        }
      }
    }
  }
}
