import path from "node:path";
import type { Logger } from "pino";
import type { PersistedProjectRecord, ProjectRegistry } from "../workspace-registry.js";
import { initializeDirectorylessProjectConfig } from "./project-config-storage.js";
import { ensureManagedProjectStorageRoot } from "./project-storage-paths.js";

export const BACKGROUND_TASK_PROJECT_DISPLAY_NAME = "后台任务";

export interface EnsureBackgroundTaskProjectInput {
  paseoHome: string;
  projectId: string;
  displayName?: string;
  projectRegistry: Pick<ProjectRegistry, "get" | "upsert">;
  logger?: Pick<Logger, "info" | "warn">;
  timestamp?: string;
}

const restoresInFlight = new Map<string, Promise<PersistedProjectRecord>>();

/**
 * Restores a deleted managed Project for a background task that still references its original
 * projectId. Existing Projects are returned untouched so archived state keeps its usual handling.
 */
export function ensureBackgroundTaskProject(
  input: EnsureBackgroundTaskProjectInput,
): Promise<PersistedProjectRecord> {
  const projectId = input.projectId.trim();
  if (!projectId) {
    throw new Error("Project id is required");
  }
  const key = `${path.resolve(input.paseoHome)}\0${projectId}`;
  const pending = restoresInFlight.get(key);
  if (pending) {
    return pending;
  }
  const restore = restoreManagedProject({ ...input, projectId });
  restoresInFlight.set(key, restore);
  void restore
    .finally(() => {
      if (restoresInFlight.get(key) === restore) {
        restoresInFlight.delete(key);
      }
    })
    .catch(() => undefined);
  return restore;
}

async function restoreManagedProject(
  input: EnsureBackgroundTaskProjectInput & { projectId: string },
): Promise<PersistedProjectRecord> {
  const existing = await input.projectRegistry.get(input.projectId);
  if (existing) {
    return existing;
  }
  const timestamp = input.timestamp ?? new Date().toISOString();
  const record: PersistedProjectRecord = {
    projectId: input.projectId,
    rootPath: null,
    kind: "non_git",
    displayName: input.displayName?.trim() || BACKGROUND_TASK_PROJECT_DISPLAY_NAME,
    projectKey: null,
    customName: null,
    customIconRevision: null,
    parentProjectId: null,
    createdAt: timestamp,
    updatedAt: timestamp,
    archivedAt: null,
  };
  await ensureManagedProjectStorageRoot(input.paseoHome, record.projectId);
  const initialized = await initializeDirectorylessProjectConfig({
    paseoHome: input.paseoHome,
    project: record,
  });
  if (!initialized.ok) {
    input.logger?.warn(
      { projectId: record.projectId, error: initialized.error },
      "Failed to initialize recreated background task Project configuration; using defaults",
    );
  }
  await input.projectRegistry.upsert(record);
  input.logger?.info(
    { projectId: record.projectId, displayName: record.displayName },
    "Recreated deleted managed Project for background task",
  );
  return record;
}
