import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import type { PluginHookEvents } from "@getpaseo/plugin/server";
import { createTestLogger } from "../test-utils/test-logger.js";
import { subscribeWorkspaceArchiveLifecycle } from "./workspace-archive-lifecycle.js";
import {
  createPersistedWorkspaceRecord,
  FileBackedWorkspaceRegistry,
} from "./workspace-registry.js";

let directory: string;
let filename: string;
let registry: FileBackedWorkspaceRegistry;
const stamp = "2026-12-06T12:00:00.000Z";
const events: Array<{
  name: string;
  event: PluginHookEvents["workspace.archive.after"];
}> = [];

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "workspace-archive-lifecycle-"));
  filename = path.join(directory, "workspaces.json");
  registry = new FileBackedWorkspaceRegistry(filename, createTestLogger());
  events.length = 0;
  await registry.upsert(
    createPersistedWorkspaceRecord({
      workspaceId: "wks_archive",
      projectId: "prj_archive",
      cwd: directory,
      kind: "directory",
      displayName: "archive",
      title: "Archive notification",
      metadata: { probe: true },
      createdAt: stamp,
      updatedAt: stamp,
    }),
  );
});

afterEach(async () => {
  await rm(directory, { recursive: true, force: true });
});

function observe() {
  return subscribeWorkspaceArchiveLifecycle(registry, {
    emit(name, event) {
      if (name === "workspace.archive.after") {
        events.push({
          name,
          event: event as PluginHookEvents["workspace.archive.after"],
        });
      }
    },
  });
}

test("publishes the committed archive once across concurrent archives and retries", async () => {
  observe();
  expect(
    await Promise.all([
      registry.archive("wks_archive", stamp),
      registry.archive("wks_archive", "2026-12-06T12:00:01.000Z"),
    ]),
  ).toEqual([true, false]);
  expect(await registry.archive("wks_archive", stamp)).toBe(false);
  expect(events).toEqual([
    {
      name: "workspace.archive.after",
      event: {
        workspace: {
          id: "wks_archive",
          projectId: "prj_archive",
          cwd: directory,
          name: "Archive notification",
          archivedAt: stamp,
          untrusted: false,
          metadata: { probe: true },
        },
      },
    },
  ]);
  expect(JSON.parse(await readFile(filename, "utf8"))[0].archivedAt).toBe(stamp);
});

test("does not notify for upserts, removes, missing IDs, or after unsubscribe", async () => {
  const unsubscribe = observe();
  expect(await registry.archive("wks_missing", stamp)).toBe(false);
  const workspace = (await registry.get("wks_archive"))!;
  await registry.upsert({ ...workspace, archivedAt: stamp });
  await registry.remove("wks_archive");
  expect(events).toEqual([]);
  await registry.upsert(workspace);
  unsubscribe();
  expect(await registry.archive("wks_archive", stamp)).toBe(true);
  expect(events).toEqual([]);
});

test("a failed durable archive does not notify or change the active record", async () => {
  observe();
  await rm(filename);
  await mkdir(filename);
  await expect(registry.archive("wks_archive", stamp)).rejects.toThrow();
  expect((await registry.get("wks_archive"))?.archivedAt).toBeNull();
  expect(events).toEqual([]);
});

test("a notification dispatch failure does not reject or roll back the committed archive", async () => {
  subscribeWorkspaceArchiveLifecycle(registry, {
    emit() {
      throw new Error("archive notification dispatch failed");
    },
  });
  observe();
  expect(await registry.archive("wks_archive", stamp)).toBe(true);
  expect((await registry.get("wks_archive"))?.archivedAt).toBe(stamp);
  expect(events).toHaveLength(1);
  expect(await registry.archive("wks_archive", stamp)).toBe(false);
  expect(events).toHaveLength(1);
});
