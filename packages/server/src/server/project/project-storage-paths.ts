import { createHash } from "node:crypto";
import { cp, lstat, mkdir, readdir, realpath, rename, rm, rmdir } from "node:fs/promises";
import path from "node:path";
import type { PersistedProjectRecord } from "../workspace-registry.js";
import { projectPathExists, runProjectStorageOperation } from "./project-filesystem.js";

const SAFE_STORAGE_ID = /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/u;
const RESERVED_PROJECT_STORAGE_NAMES = new Set([
  "configs",
  "directories",
  "icons",
  "projects.json",
  "workspaces.json",
]);
const RESERVED_PASEO_HOME_STORAGE_NAMES = new Set([
  "agents",
  "attachments",
  "cache",
  "clients",
  "config.json",
  "daemon.log",
  "extensions",
  "memory",
  "orchestration-preferences.json",
  "paseo.pid",
  "plugins",
  "projects",
  "schedules",
  "skills",
  "skills-materialized",
  "terminals",
  "workflow-runs",
  "workflows",
  "workspaces",
  "worktrees",
]);
const NO_RESERVED_STORAGE_NAMES = new Set<string>();

function storageDirectoryName(id: string, reservedNames: ReadonlySet<string>): string {
  if (
    SAFE_STORAGE_ID.test(id) &&
    id !== "." &&
    id !== ".." &&
    !reservedNames.has(id.toLowerCase())
  ) {
    return id;
  }
  return `legacy-${createHash("sha256").update(id).digest("hex")}`;
}

function resolveManagedStoragePath(
  paseoHome: string,
  collection: string,
  id: string,
  reservedNames: ReadonlySet<string>,
): string {
  const collectionRoot = path.resolve(paseoHome, collection);
  const resolved = path.resolve(collectionRoot, storageDirectoryName(id, reservedNames));
  if (path.dirname(resolved) !== collectionRoot) {
    throw new Error(`Invalid managed ${collection} storage id`);
  }
  return resolved;
}

export function resolveManagedProjectPath(paseoHome: string, projectId: string): string {
  return resolveManagedStoragePath(
    paseoHome,
    "projects",
    projectId,
    RESERVED_PROJECT_STORAGE_NAMES,
  );
}

export function resolveManagedProjectStorageRoot(paseoHome: string, projectId: string): string {
  return resolveManagedProjectPath(paseoHome, projectId);
}

export function resolveLegacyManagedProjectStorageRoot(
  paseoHome: string,
  projectId: string,
): string {
  const homeRoot = path.resolve(paseoHome);
  const resolved = path.resolve(
    homeRoot,
    storageDirectoryName(projectId, RESERVED_PASEO_HOME_STORAGE_NAMES),
  );
  if (path.dirname(resolved) !== homeRoot) {
    throw new Error("Invalid managed Project storage id");
  }
  return resolved;
}

export function resolveManagedWorkspacePath(
  paseoHome: string,
  projectId: string,
  workspaceId: string,
): string {
  return resolveManagedStoragePath(
    resolveManagedProjectStorageRoot(paseoHome, projectId),
    "workspaces",
    workspaceId,
    NO_RESERVED_STORAGE_NAMES,
  );
}

export function resolveProjectPath(input: {
  paseoHome: string;
  project: Pick<PersistedProjectRecord, "projectId" | "rootPath">;
}): string {
  return resolveManagedProjectStorageRoot(input.paseoHome, input.project.projectId);
}

function resolveLegacyManagedProjectPath(paseoHome: string, projectId: string): string {
  const projectKey = createHash("sha256").update(projectId).digest("hex");
  return path.join(paseoHome, "projects", "directories", projectKey);
}

function resolveLegacyProjectConfigDirectory(paseoHome: string, projectId: string): string {
  const projectKey = createHash("sha256").update(projectId).digest("hex");
  return path.join(paseoHome, "projects", "configs", projectKey);
}

function resolveLegacyManagedWorkspacePath(paseoHome: string, workspaceId: string): string {
  return resolveManagedStoragePath(paseoHome, "workspaces", workspaceId, NO_RESERVED_STORAGE_NAMES);
}

function resolveLegacyProjectWorkspacePath(
  paseoHome: string,
  projectId: string,
  workspaceId: string,
): string {
  return resolveManagedStoragePath(
    resolveLegacyManagedProjectStorageRoot(paseoHome, projectId),
    "workspaces",
    workspaceId,
    NO_RESERVED_STORAGE_NAMES,
  );
}

export function ensureManagedProjectPath(paseoHome: string, projectId: string): Promise<string> {
  return runProjectStorageOperation(resolveManagedProjectPath(paseoHome, projectId), () =>
    ensureProjectPath(paseoHome, projectId),
  );
}

async function ensureProjectPath(paseoHome: string, projectId: string): Promise<string> {
  const projectPath = resolveManagedProjectPath(paseoHome, projectId);
  const legacyPath = resolveLegacyManagedProjectPath(paseoHome, projectId);
  await mkdir(path.dirname(projectPath), { recursive: true });

  if ((await projectPathExists(legacyPath)) && !(await projectPathExists(projectPath))) {
    await rename(legacyPath, projectPath);
  } else {
    await mkdir(projectPath, { recursive: true });
    if (await projectPathExists(legacyPath)) {
      await cp(legacyPath, projectPath, {
        recursive: true,
        force: false,
        errorOnExist: false,
      });
    }
  }
  return projectPath;
}

async function mergeManagedStorageWithoutOverwrite(
  source: string,
  destination: string,
): Promise<void> {
  if (!(await projectPathExists(destination))) {
    await rename(source, destination);
    return;
  }
  if (!(await lstat(source)).isDirectory() || !(await lstat(destination)).isDirectory()) {
    return;
  }
  for (const entry of await readdir(source)) {
    await mergeManagedStorageWithoutOverwrite(
      path.join(source, entry),
      path.join(destination, entry),
    );
  }
  try {
    await rmdir(source);
  } catch {
    // Keep unresolved conflicts in the legacy location rather than deleting data.
  }
}

export function ensureManagedProjectStorageRoot(
  paseoHome: string,
  projectId: string,
): Promise<string> {
  return runProjectStorageOperation(resolveManagedProjectPath(paseoHome, projectId), () =>
    ensureProjectStorageRoot(paseoHome, projectId),
  );
}

// Every workspace descriptor ensures its Project root before reading it, so one
// `fetch_workspaces_request` for a Project with hundreds of workspaces would walk the
// legacy merge tree hundreds of times. The root layout only needs to be reconciled once
// per process; removals below invalidate the entry, and workspace creation still mkdirs.
const ensuredProjectStorageRoots = new Map<string, Promise<string>>();

function ensureProjectStorageRoot(paseoHome: string, projectId: string): Promise<string> {
  const cacheKey = resolveManagedProjectPath(paseoHome, projectId);
  const cached = ensuredProjectStorageRoots.get(cacheKey);
  if (cached) return cached;
  const pending = ensureProjectStorageRootOnce(paseoHome, projectId);
  ensuredProjectStorageRoots.set(cacheKey, pending);
  void (async () => {
    try {
      await pending;
    } catch {
      if (ensuredProjectStorageRoots.get(cacheKey) === pending) {
        ensuredProjectStorageRoots.delete(cacheKey);
      }
    }
  })();
  return pending;
}

async function ensureProjectStorageRootOnce(paseoHome: string, projectId: string): Promise<string> {
  const projectStorageRoot = await ensureProjectPath(paseoHome, projectId);
  const legacyProjectStorageRoot = resolveLegacyManagedProjectStorageRoot(paseoHome, projectId);
  if (await projectPathExists(legacyProjectStorageRoot)) {
    await mergeManagedStorageWithoutOverwrite(legacyProjectStorageRoot, projectStorageRoot);
  }

  const legacyCodeReposPath = path.join(projectStorageRoot, "code_repos");
  if (
    (await projectPathExists(legacyCodeReposPath)) &&
    (await lstat(legacyCodeReposPath)).isDirectory()
  ) {
    for (const entry of await readdir(legacyCodeReposPath)) {
      await mergeManagedStorageWithoutOverwrite(
        path.join(legacyCodeReposPath, entry),
        path.join(projectStorageRoot, entry),
      );
    }
    try {
      await rmdir(legacyCodeReposPath);
    } catch {
      // Keep unresolved conflicts in code_repos rather than deleting data.
    }
  }

  // Explorer always offers these managed roots, even without knowledge configuration.
  // Never initialize through a redirected Project root or replace existing entries.
  const canonicalRoot = path.join(
    await realpath(paseoHome),
    "projects",
    path.basename(projectStorageRoot),
  );
  if ((await realpath(projectStorageRoot)) === canonicalRoot) {
    for (const name of ["knowledge", ".agents", ".agent", ".claude", ".codex", ".trae"]) {
      try {
        await mkdir(path.join(canonicalRoot, name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
  }
  return projectStorageRoot;
}

export function ensureManagedWorkspacePath(
  paseoHome: string,
  projectId: string,
  workspaceId: string,
): Promise<string> {
  return runProjectStorageOperation(resolveManagedProjectPath(paseoHome, projectId), async () => {
    await ensureProjectStorageRoot(paseoHome, projectId);
    const workspacePath = resolveManagedWorkspacePath(paseoHome, projectId, workspaceId);
    const legacyPath = resolveLegacyManagedWorkspacePath(paseoHome, workspaceId);
    const legacyExists = await projectPathExists(legacyPath);
    if (legacyExists && !(await projectPathExists(workspacePath))) {
      await mkdir(path.dirname(workspacePath), { recursive: true });
      await rename(legacyPath, workspacePath);
    } else {
      await mkdir(workspacePath, { recursive: true });
      if (legacyExists) {
        await cp(legacyPath, workspacePath, {
          recursive: true,
          force: false,
          errorOnExist: false,
        });
        await rm(legacyPath, { recursive: true, force: true });
      }
    }
    return workspacePath;
  });
}

export async function removeManagedProjectStorage(
  paseoHome: string,
  projectId: string,
): Promise<void> {
  ensuredProjectStorageRoots.delete(resolveManagedProjectPath(paseoHome, projectId));
  await Promise.all([
    rm(resolveManagedProjectPath(paseoHome, projectId), { recursive: true, force: true }),
    rm(resolveLegacyManagedProjectPath(paseoHome, projectId), { recursive: true, force: true }),
    rm(resolveLegacyProjectConfigDirectory(paseoHome, projectId), {
      recursive: true,
      force: true,
    }),
    rm(resolveLegacyManagedProjectStorageRoot(paseoHome, projectId), {
      recursive: true,
      force: true,
    }),
  ]);
}

export async function removeManagedWorkspaceStorage(
  paseoHome: string,
  projectId: string,
  workspaceId: string,
): Promise<void> {
  await Promise.all([
    rm(resolveManagedWorkspacePath(paseoHome, projectId, workspaceId), {
      recursive: true,
      force: true,
    }),
    rm(resolveLegacyProjectWorkspacePath(paseoHome, projectId, workspaceId), {
      recursive: true,
      force: true,
    }),
    rm(resolveLegacyManagedWorkspacePath(paseoHome, workspaceId), {
      recursive: true,
      force: true,
    }),
  ]);
  await rmdir(
    path.join(resolveManagedProjectStorageRoot(paseoHome, projectId), "workspaces"),
  ).catch(() => undefined);
  await rmdir(
    path.join(resolveLegacyManagedProjectStorageRoot(paseoHome, projectId), "workspaces"),
  ).catch(() => undefined);
}
