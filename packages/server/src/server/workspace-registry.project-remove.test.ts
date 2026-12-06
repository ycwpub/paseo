import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";

import { createTestLogger } from "../test-utils/test-logger.js";
import { writeJsonFileAtomic } from "./atomic-file.js";
import { createPersistedProjectRecord, FileBackedProjectRegistry } from "./workspace-registry.js";

test.each([null, "2026-12-01T00:00:00.000Z"])(
  "rejects parent removal without mutation when child archivedAt is %s",
  async (archivedAt) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "project-remove-registry-"));
    const filePath = path.join(home, "projects.json");
    const logger = createTestLogger();
    const registry = new FileBackedProjectRegistry(filePath, logger);
    const timestamp = "2026-12-01T00:00:00.000Z";
    const parent = createPersistedProjectRecord({
      projectId: "prj_parent",
      rootPath: null,
      kind: "non_git",
      displayName: "Parent",
      createdAt: timestamp,
      updatedAt: timestamp,
    });
    const child = createPersistedProjectRecord({
      ...parent,
      projectId: "prj_child",
      parentProjectId: parent.projectId,
      displayName: "Child",
      archivedAt,
    });
    try {
      await registry.upsert(parent);
      await registry.upsert(child);
      const before = await readFile(filePath, "utf8");
      const mutations: string[] = [];
      registry.subscribeToMutations((mutation) => {
        mutations.push(`${mutation.kind}:${mutation.projectId}`);
      });

      await expect(registry.remove(parent.projectId)).rejects.toThrow(
        "Cannot remove a project with child projects. Remove its child projects first.",
      );

      expect(await registry.list()).toEqual([parent, child]);
      expect(await readFile(filePath, "utf8")).toBe(before);
      expect(mutations).toEqual([]);
      const reloaded = new FileBackedProjectRegistry(filePath, logger);
      expect(await reloaded.list()).toEqual([parent, child]);

      await registry.remove(child.projectId);
      await registry.remove(parent.projectId);
      await registry.remove(parent.projectId);
      expect(await registry.list()).toEqual([]);
      expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual([]);
      expect(mutations).toEqual(["remove:prj_child", "remove:prj_parent"]);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

test("parent removal checks child records after queued mutations commit", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "project-remove-queued-"));
  const filePath = path.join(home, "projects.json");
  const writeStarted = Promise.withResolvers<void>();
  const releaseWrite = Promise.withResolvers<void>();
  let pauseWrite = false;
  let writes = 0;
  const registry = new FileBackedProjectRegistry(filePath, createTestLogger(), {
    writeRecords: async (target, records) => {
      writes++;
      if (pauseWrite) {
        writeStarted.resolve();
        await releaseWrite.promise;
      }
      await writeJsonFileAtomic(target, records);
    },
  });
  const timestamp = "2026-12-01T00:00:00.000Z";
  const parent = createPersistedProjectRecord({
    projectId: "prj_parent",
    rootPath: null,
    kind: "non_git",
    displayName: "Parent",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  const child = createPersistedProjectRecord({
    ...parent,
    projectId: "prj_child",
    parentProjectId: parent.projectId,
    displayName: "Child",
  });
  try {
    await registry.upsert(parent);
    pauseWrite = true;
    const childWrite = registry.upsert(child);
    await writeStarted.promise;
    expect(await registry.list()).toEqual([parent]);
    const rejected = expect(registry.remove(parent.projectId)).rejects.toThrow(
      "Cannot remove a project with child projects. Remove its child projects first.",
    );
    releaseWrite.resolve();
    await childWrite;
    await rejected;
    expect(await registry.list()).toEqual([parent, child]);
    expect(JSON.parse(await readFile(filePath, "utf8"))).toEqual([parent, child]);
    expect(writes).toBe(2);
  } finally {
    releaseWrite.resolve();
    await rm(home, { recursive: true, force: true });
  }
});
