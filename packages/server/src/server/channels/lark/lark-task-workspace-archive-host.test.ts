import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { WorkspaceActivityOperations } from "../../workspace-activity-operations.js";
import { WorkspaceArchiveOperations } from "../../workspace-archive-operations.js";
import {
  createPersistedWorkspaceRecord,
  FileBackedWorkspaceRegistry,
} from "../../workspace-registry.js";
import { createLarkTaskWorkspaceArchiveHost } from "./lark-task-workspace-archive-host.js";
import { archiveLarkTaskWorkspace } from "./lark-task-workspace-archive.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test.each(["pin", "agent", "pending-resource", "manual-archive"])(
  "rechecks %s after waiting for the shared checkout gate",
  async (scenario) => {
    const root = await mkdtemp(path.join(tmpdir(), "lark-archive-gate-"));
    const logger = pino({ level: "silent" });
    const activity = new WorkspaceActivityOperations();
    const operations = new WorkspaceArchiveOperations();
    const registry = new FileBackedWorkspaceRegistry(path.join(root, "workspaces.json"), logger, {
      runWorkspaceActivity: activity.run.bind(activity),
    });
    const release = deferred();
    const queued = deferred();
    const resourceRelease = deferred();
    let pendingResource: Promise<void> | undefined;
    const agents = [{ id: "task", workspaceId: "ws" }];
    const archive = vi.fn(async () => {
      await registry.archive("ws", "auto");
    });
    const original = operations.withCheckout;
    let calls = 0;
    vi.spyOn(operations, "withCheckout").mockImplementation((cwd, run) => {
      const result = original.call(operations, cwd, run);
      if (++calls === 2) queued.resolve();
      return result as ReturnType<typeof run>;
    });
    const holding = operations.withCheckout(root, () => release.promise);
    try {
      await registry.upsert(
        createPersistedWorkspaceRecord({
          workspaceId: "ws",
          projectId: "project",
          cwd: root,
          kind: "directory",
          displayName: "Task",
          createdAt: "date",
          updatedAt: "date",
        }),
      );
      const host = createLarkTaskWorkspaceArchiveHost({
        workspaceRegistry: registry,
        workspaceArchiveOperations: operations,
        workspaceActivityOperations: activity,
        paseoHome: root,
        listLiveAgents: () => agents,
        listStoredAgents: async () => [{ id: "task" }],
        hasResources: async () => false,
        archiveWorkspace: archive,
      });
      const archiving = archiveLarkTaskWorkspace({
        createdWorkspaceId: "ws",
        agentId: "task",
        host,
        logger,
      });
      await queued.promise;
      if (scenario === "pin") {
        await registry.update("ws", (current) => ({ ...current, pinnedAt: "user-pin" }));
      } else if (scenario === "agent") {
        agents.push({ id: "joined", workspaceId: "ws" });
      } else if (scenario === "pending-resource") {
        pendingResource = activity.run("ws", () => resourceRelease.promise);
      } else {
        await registry.archive("ws", "manual");
      }
      release.resolve();
      await archiving;
      expect(archive).not.toHaveBeenCalled();
      expect((await registry.get("ws"))?.archivedAt).toBe(
        scenario === "manual-archive" ? "manual" : null,
      );
    } finally {
      release.resolve();
      resourceRelease.resolve();
      await holding;
      await pendingResource;
      await rm(root, { recursive: true, force: true });
    }
  },
);
