import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { mkdir, readFile, readdir, realpath, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import type { Logger } from "pino";
import {
  PaseoConfigSchema,
  resolvePaseoProjectDirectoryEntries,
  type PaseoProjectConfig,
} from "@getpaseo/protocol/paseo-config-schema";
import type { DaemonConfigStore } from "../daemon-config-store.js";
import type { PersistedProjectRecord, ProjectRegistry } from "../workspace-registry.js";
import { resolveProjectDirectories } from "./project-context.js";
import { readProjectConfigForProject } from "./project-config-storage.js";
import { resolveManagedProjectStorageRoot } from "./project-storage-paths.js";
import { createRunGitCommand } from "../../utils/run-git-command.js";

const INDEX_FILE_NAME = "SKILL.md";
const BRANCH_INDEX_DIRECTORY = "branches";
const BRANCH_MANIFEST_FILE = ".paseo-index-branches.json";
const SERVICE_TICK_MS = 30_000;
const MAX_INDEX_ENTRIES = 2_000;
const IGNORED_DIRECTORY_NAMES = new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".expo",
  ".gradle",
]);

export interface ProjectIndexDocumentInput {
  project: Pick<PersistedProjectRecord, "projectId" | "displayName" | "customName" | "rootPath">;
  projectDirectories: readonly string[];
  knowledgeDirectories: readonly string[];
  entries: readonly { kind: "project" | "knowledge"; root: string; path: string }[];
  truncated: boolean;
  branch?: string;
}

function yamlQuoted(value: string): string {
  return JSON.stringify(value);
}

export function buildProjectIndexSkillDocument(input: ProjectIndexDocumentInput): string {
  const projectName = input.project.customName ?? input.project.displayName;
  const branchSuffix = input.branch
    ? `-${createHash("sha256").update(input.branch).digest("hex").slice(0, 10)}`
    : "";
  const entryLines = input.entries.map(
    (entry) => `- [${entry.kind}] ${entry.path} (root: ${entry.root})`,
  );
  return [
    "---",
    `name: ${yamlQuoted(`project-index-${input.project.projectId}${branchSuffix}`)}`,
    `description: ${yamlQuoted(
      `Generated index for ${projectName}${input.branch ? ` (${input.branch})` : ""}`,
    )}`,
    "---",
    "",
    `# Project index: ${projectName}`,
    "",
    `Project ID: \`${input.project.projectId}\``,
    `Project directory: \`${input.project.rootPath}\``,
    ...(input.branch ? [`Git branch: \`${input.branch}\``] : []),
    "",
    "## Usage",
    "",
    "- Use this index before broad filesystem searches.",
    "- Load project files only when they are relevant to the current task.",
    "- Knowledge roots contain optional background material; load and adopt only the files relevant to the current task.",
    "",
    "## Project directories",
    "",
    ...(input.projectDirectories.length > 0
      ? input.projectDirectories.map((directory) => `- ${directory}`)
      : ["- None"]),
    "",
    "## General knowledge roots",
    "",
    ...(input.knowledgeDirectories.length > 0
      ? input.knowledgeDirectories.map((directory) => `- ${directory}`)
      : ["- None"]),
    "",
    "## Indexed files and directories",
    "",
    ...(entryLines.length > 0 ? entryLines : ["- No readable entries found."]),
    ...(input.truncated
      ? [
          "",
          `> Index truncated after ${MAX_INDEX_ENTRIES} entries. Inspect the listed roots directly for additional files.`,
        ]
      : []),
    "",
  ].join("\n");
}

interface GitRootGroup {
  gitRoot: string;
  roots: Array<{ kind: "project" | "knowledge"; path: string }>;
  branches: string[];
}

const runIndexGit = createRunGitCommand("project-index", { priority: "background" });

async function gitOutput(cwd: string, args: string[]): Promise<string | null> {
  try {
    return (await runIndexGit(args, { cwd })).stdout.trim();
  } catch {
    return null;
  }
}

async function collectGitRootGroups(
  roots: readonly { kind: "project" | "knowledge"; path: string }[],
): Promise<{
  gitGroups: GitRootGroup[];
  plainRoots: Array<{ kind: "project" | "knowledge"; path: string }>;
}> {
  const groups = new Map<string, GitRootGroup>();
  const plainRoots: Array<{ kind: "project" | "knowledge"; path: string }> = [];
  for (const root of roots) {
    const gitRoot = await gitOutput(root.path, ["rev-parse", "--show-toplevel"]);
    if (!gitRoot) {
      plainRoots.push(root);
      continue;
    }
    const group = groups.get(gitRoot) ?? { gitRoot, roots: [], branches: [] };
    group.roots.push(root);
    groups.set(gitRoot, group);
  }
  for (const group of groups.values()) {
    group.branches =
      (await gitOutput(group.gitRoot, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]))
        ?.split("\n")
        .map((branch) => branch.trim())
        .filter(Boolean)
        .sort() ?? [];
  }
  return { gitGroups: [...groups.values()], plainRoots };
}

async function collectGitBranchEntries(
  group: GitRootGroup,
  branch: string,
): Promise<ProjectIndexDocumentInput["entries"]> {
  const entries: Array<ProjectIndexDocumentInput["entries"][number]> = [];
  for (const root of group.roots) {
    let canonicalRoot = root.path;
    try {
      canonicalRoot = await realpath(root.path);
    } catch {}
    const relativeRoot = path.relative(group.gitRoot, canonicalRoot);
    const args = ["ls-tree", "-r", "--name-only", branch];
    if (relativeRoot) args.push("--", relativeRoot);
    const output = await gitOutput(group.gitRoot, args);
    if (!output) continue;
    entries.push(
      ...output
        .split("\n")
        .filter(Boolean)
        .slice(0, MAX_INDEX_ENTRIES)
        .map((entry) => ({
          kind: root.kind,
          root: root.path,
          path: relativeRoot ? path.relative(relativeRoot, entry) : entry,
        })),
    );
  }
  return entries;
}

function branchIndexRelativePath(gitRoot: string, branch: string): string {
  const repoKey = createHash("sha256").update(gitRoot).digest("hex").slice(0, 12);
  return path.join(BRANCH_INDEX_DIRECTORY, repoKey, encodeURIComponent(branch), INDEX_FILE_NAME);
}

function isWithin(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

async function collectDirectoryEntries(input: {
  roots: readonly { kind: "project" | "knowledge"; path: string }[];
  excludedRoots: readonly string[];
}): Promise<{ entries: ProjectIndexDocumentInput["entries"]; truncated: boolean }> {
  const entries: Array<{ kind: "project" | "knowledge"; root: string; path: string }> = [];
  let truncated = false;

  const visit = async (kind: "project" | "knowledge", root: string, current: string) => {
    if (entries.length >= MAX_INDEX_ENTRIES) {
      truncated = true;
      return;
    }
    if (current !== root && input.excludedRoots.some((excluded) => isWithin(excluded, current))) {
      return;
    }
    let children: Dirent<string>[];
    try {
      children = await readdir(current, { withFileTypes: true });
    } catch {
      return;
    }
    children.sort((left, right) => left.name.localeCompare(right.name));
    for (const child of children) {
      if (entries.length >= MAX_INDEX_ENTRIES) {
        truncated = true;
        return;
      }
      if (child.isDirectory() && IGNORED_DIRECTORY_NAMES.has(child.name)) continue;
      const absolute = path.join(current, child.name);
      if (input.excludedRoots.some((excluded) => isWithin(excluded, absolute))) continue;
      entries.push({
        kind,
        root,
        path: path.relative(root, absolute) || ".",
      });
      if (child.isDirectory()) await visit(kind, root, absolute);
    }
  };

  for (const root of input.roots) {
    await visit(root.kind, root.path, root.path);
  }
  return { entries, truncated };
}

async function loadProjectConfig(
  paseoHome: string,
  project: PersistedProjectRecord,
): Promise<PaseoProjectConfig | undefined> {
  const result = await readProjectConfigForProject({ paseoHome, project });
  if (!result.ok || result.config === null) return undefined;
  return PaseoConfigSchema.parse(result.config).project;
}

function resolveIndexProjectRoot(
  paseoHome: string,
  project: PersistedProjectRecord,
  projectConfig: PaseoProjectConfig | undefined,
): string | null {
  if (project.rootPath) return project.rootPath;
  const configuredRoot = resolvePaseoProjectDirectoryEntries(projectConfig?.directories)
    .project.filter((entry) => entry.enabled)
    .map((entry) =>
      entry.path
        .trim()
        .replace(
          /\{\{\s*projectRoot\s*\}\}/gu,
          resolveManagedProjectStorageRoot(paseoHome, project.projectId),
        ),
    )
    .find(Boolean);
  if (!configuredRoot) return null;
  if (configuredRoot === "~") return homedir();
  if (configuredRoot.startsWith("~/") || configuredRoot.startsWith(`~${path.sep}`)) {
    return path.resolve(homedir(), configuredRoot.slice(2));
  }
  return path.isAbsolute(configuredRoot) ? path.resolve(configuredRoot) : null;
}

export class ProjectIndexService {
  private readonly projectRegistry: Pick<ProjectRegistry, "list">;
  private readonly daemonConfigStore: DaemonConfigStore;
  private readonly paseoHome: string;
  private readonly logger: Logger;
  private timer: NodeJS.Timeout | null = null;
  private running: Promise<void> | null = null;
  private lifecycleGeneration = 0;

  constructor(input: {
    projectRegistry: Pick<ProjectRegistry, "list">;
    daemonConfigStore: DaemonConfigStore;
    paseoHome: string;
    logger: Logger;
  }) {
    this.projectRegistry = input.projectRegistry;
    this.daemonConfigStore = input.daemonConfigStore;
    this.paseoHome = input.paseoHome;
    this.logger = input.logger.child({ module: "project-index-service" });
  }

  async start(): Promise<void> {
    if (this.timer) return;
    const generation = this.lifecycleGeneration;
    await this.runOnce();
    if (this.timer || generation !== this.lifecycleGeneration) return;
    this.timer = setInterval(() => void this.runOnce(), SERVICE_TICK_MS);
    this.timer.unref();
  }

  stop(): void {
    this.lifecycleGeneration += 1;
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async runOnce(): Promise<void> {
    if (this.running) return this.running;
    this.running = this.refreshAll().finally(() => {
      this.running = null;
    });
    return this.running;
  }

  private async refreshAll(): Promise<void> {
    const projects = await this.projectRegistry.list();
    await Promise.all(
      projects
        .filter((project) => !project.archivedAt)
        .map((project) =>
          this.refreshProject(project).catch((error) => {
            this.logger.warn(
              { err: error, projectId: project.projectId, rootPath: project.rootPath },
              "Failed to refresh project index Skill",
            );
          }),
        ),
    );
  }

  private async refreshProject(project: PersistedProjectRecord): Promise<void> {
    const projectConfig = await loadProjectConfig(this.paseoHome, project);
    if (projectConfig?.indexSkill?.autoGenerate !== true) return;
    const projectRoot = resolveIndexProjectRoot(this.paseoHome, project, projectConfig);
    if (!projectRoot) return;
    const variables = {
      ...projectConfig.variables,
      projectId: project.projectId,
      projectName: project.customName ?? project.displayName,
      projectRoot,
    };
    const directories = await resolveProjectDirectories({
      projectId: project.projectId,
      projectRoot,
      workspaceId: "__project_index__",
      workspaceDirectory: projectRoot,
      projectConfig,
      paseoHome: this.paseoHome,
      variables,
    });
    if (directories.indexSkill.length === 0) {
      this.logger.warn(
        { projectId: project.projectId },
        "Project index generation is enabled but no index Skill directory is configured",
      );
      return;
    }
    const intervalMinutes =
      projectConfig.indexSkill.updateIntervalMinutes ??
      this.daemonConfigStore.get().projectIndexing.updateIntervalMinutes;
    const sourceRoots = [
      ...directories.project.map((entry) => ({ kind: "project" as const, path: entry })),
      ...directories.knowledge.map((entry) => ({ kind: "knowledge" as const, path: entry })),
    ];
    const { gitGroups, plainRoots } = await collectGitRootGroups(sourceRoots);
    const branchManifest = gitGroups.map((group) => ({
      repository: createHash("sha256").update(group.gitRoot).digest("hex").slice(0, 12),
      branches: group.branches,
    }));
    const serializedManifest = `${JSON.stringify(branchManifest, null, 2)}\n`;
    const now = Date.now();
    const due = (
      await Promise.all(
        directories.indexSkill.map(async (directory) => {
          const file = path.join(directory, INDEX_FILE_NAME);
          const manifestFile = path.join(directory, BRANCH_MANIFEST_FILE);
          let manifestChanged = branchManifest.length > 0;
          try {
            manifestChanged = (await readFile(manifestFile, "utf8")) !== serializedManifest;
          } catch (error) {
            manifestChanged =
              (error as NodeJS.ErrnoException).code === "ENOENT" ? branchManifest.length > 0 : true;
          }
          if (manifestChanged) return true;
          const expectedFiles = gitGroups.flatMap((group) =>
            group.branches.map((branch) =>
              path.join(directory, branchIndexRelativePath(group.gitRoot, branch)),
            ),
          );
          try {
            const files = [
              ...expectedFiles,
              ...(plainRoots.length > 0 || gitGroups.length === 0 ? [file] : []),
            ];
            const stats = await Promise.all(files.map((candidate) => stat(candidate)));
            return stats.some((entry) => now - entry.mtimeMs >= intervalMinutes * 60_000);
          } catch {
            return true;
          }
        }),
      )
    ).some(Boolean);
    if (!due) return;

    const plainCollected = await collectDirectoryEntries({
      roots: plainRoots,
      excludedRoots: directories.indexSkill,
    });
    const branchEntries = new Map<string, ProjectIndexDocumentInput["entries"]>();
    for (const group of gitGroups) {
      for (const branch of group.branches) {
        branchEntries.set(
          branchIndexRelativePath(group.gitRoot, branch),
          await collectGitBranchEntries(group, branch),
        );
      }
    }
    for (const directory of directories.indexSkill) {
      await mkdir(directory, { recursive: true });
      await rm(path.join(directory, BRANCH_INDEX_DIRECTORY), { recursive: true, force: true });
      if (plainRoots.length > 0 || gitGroups.length === 0) {
        const content = buildProjectIndexSkillDocument({
          project,
          projectDirectories: directories.project,
          knowledgeDirectories: directories.knowledge,
          entries: plainCollected.entries,
          truncated: plainCollected.truncated,
        });
        await writeFile(path.join(directory, INDEX_FILE_NAME), content);
      } else {
        try {
          await unlink(path.join(directory, INDEX_FILE_NAME));
        } catch {}
      }
      for (const group of gitGroups) {
        for (const branch of group.branches) {
          const outputFile = path.join(directory, branchIndexRelativePath(group.gitRoot, branch));
          await mkdir(path.dirname(outputFile), { recursive: true });
          const entries = branchEntries.get(branchIndexRelativePath(group.gitRoot, branch))!;
          await writeFile(
            outputFile,
            buildProjectIndexSkillDocument({
              project,
              projectDirectories: group.roots
                .filter((root) => root.kind === "project")
                .map((root) => root.path),
              knowledgeDirectories: group.roots
                .filter((root) => root.kind === "knowledge")
                .map((root) => root.path),
              entries,
              truncated: entries.length >= MAX_INDEX_ENTRIES,
              branch,
            }),
          );
        }
      }
      await writeFile(path.join(directory, BRANCH_MANIFEST_FILE), serializedManifest);
    }
    this.logger.info(
      {
        projectId: project.projectId,
        indexDirectories: directories.indexSkill,
        entryCount:
          plainCollected.entries.length +
          [...branchEntries.values()].reduce((count, entries) => count + entries.length, 0),
        truncated: plainCollected.truncated,
        branchCount: branchManifest.reduce((count, group) => count + group.branches.length, 0),
      },
      "Project index Skill refreshed",
    );
  }
}
