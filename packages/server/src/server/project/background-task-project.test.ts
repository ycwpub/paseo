import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { FileBackedProjectRegistry } from "../workspace-registry.js";
import {
  BACKGROUND_TASK_PROJECT_DISPLAY_NAME,
  ensureBackgroundTaskProject,
} from "./background-task-project.js";
import { resolveManagedProjectStorageRoot } from "./project-storage-paths.js";

const PROJECT_ID = "prj_0123456789abcdef";

describe("ensureBackgroundTaskProject", () => {
  let paseoHome: string;
  let projectRegistry: FileBackedProjectRegistry;
  const logger = createTestLogger();

  beforeEach(async () => {
    paseoHome = mkdtempSync(path.join(tmpdir(), "background-task-project-test-"));
    projectRegistry = new FileBackedProjectRegistry(
      path.join(paseoHome, "projects", "projects.json"),
      logger,
    );
    await projectRegistry.initialize();
  });

  afterEach(() => {
    rmSync(paseoHome, { recursive: true, force: true });
  });

  test("recreates a deleted managed Project with the original id, storage and default config", async () => {
    const restored = await ensureBackgroundTaskProject({
      paseoHome,
      projectId: PROJECT_ID,
      displayName: "飞书工作台",
      projectRegistry,
      logger,
      timestamp: "2026-12-21T00:00:00.000Z",
    });

    expect(restored).toMatchObject({
      projectId: PROJECT_ID,
      rootPath: null,
      kind: "non_git",
      displayName: "飞书工作台",
      archivedAt: null,
      createdAt: "2026-12-21T00:00:00.000Z",
    });
    expect(await projectRegistry.get(PROJECT_ID)).toEqual(restored);
    const managedRoot = resolveManagedProjectStorageRoot(paseoHome, PROJECT_ID);
    expect(statSync(path.join(managedRoot, "knowledge")).isDirectory()).toBe(true);
    expect(statSync(path.join(managedRoot, "paseo.json")).isFile()).toBe(true);
  });

  test("returns an existing Project without overwriting it", async () => {
    const existing = await projectRegistry.getOrCreateActiveByRoot({
      rootPath: path.join(paseoHome, "repo"),
      kind: "git",
      displayName: "Existing",
      timestamp: "2026-12-20T00:00:00.000Z",
    });
    const upsert = vi.spyOn(projectRegistry, "upsert");

    expect(
      await ensureBackgroundTaskProject({
        paseoHome,
        projectId: existing.projectId,
        projectRegistry,
        logger,
      }),
    ).toEqual(existing);
    expect(upsert).not.toHaveBeenCalled();
  });

  test("returns archived Projects untouched so callers keep their archived handling", async () => {
    const archived = await projectRegistry.createDirectoryless!({
      displayName: "Archived",
      timestamp: "2026-12-20T00:00:00.000Z",
    });
    await projectRegistry.archive(archived.projectId, "2026-12-20T01:00:00.000Z");

    expect(
      await ensureBackgroundTaskProject({
        paseoHome,
        projectId: archived.projectId,
        projectRegistry,
        logger,
      }),
    ).toMatchObject({ projectId: archived.projectId, archivedAt: "2026-12-20T01:00:00.000Z" });
  });

  test("coalesces concurrent restores into one Project record", async () => {
    const upsert = vi.spyOn(projectRegistry, "upsert");
    const [first, second] = await Promise.all([
      ensureBackgroundTaskProject({ paseoHome, projectId: PROJECT_ID, projectRegistry, logger }),
      ensureBackgroundTaskProject({ paseoHome, projectId: PROJECT_ID, projectRegistry, logger }),
    ]);

    expect(second).toBe(first);
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(first.displayName).toBe(BACKGROUND_TASK_PROJECT_DISPLAY_NAME);
  });
});
