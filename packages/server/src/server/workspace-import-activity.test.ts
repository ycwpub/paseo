import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { createNoopWorkspaceGitService } from "./test-utils/workspace-git-service-stub.js";
import { FileBackedProjectRegistry, FileBackedWorkspaceRegistry } from "./workspace-registry.js";
import { WorkspaceActivityOperations } from "./workspace-activity-operations.js";
import { createWorkspaceProvisioningServiceWithActivity } from "./workspace-import-activity.js";

test.each([true, false])(
  "the complete import operation holds workspace activity (requested=%s)",
  async (requested) => {
    const root = await mkdtemp(path.join(os.tmpdir(), "workspace-import-activity-"));
    try {
      const logger = createTestLogger();
      const activity = new WorkspaceActivityOperations();
      const workspaces = new FileBackedWorkspaceRegistry(
        path.join(root, "workspaces.json"),
        logger,
      );
      const projects = new FileBackedProjectRegistry(path.join(root, "projects.json"), logger);
      await workspaces.initialize();
      await projects.initialize();
      const service = createWorkspaceProvisioningServiceWithActivity({
        serverId: "local-test",
        paseoHome: root,
        workspaceRegistry: workspaces,
        projectRegistry: projects,
        workspaceGitService: createNoopWorkspaceGitService(),
        isDirectory: async () => true,
        unarchiveWorkspaceAgents: async () => {},
        logger,
        runWorkspaceActivity: activity.run.bind(activity),
      });
      const workspace = await service.findOrCreateWorkspaceForDirectory(root);
      let entered!: () => void;
      let release!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const parked = new Promise<void>((resolve) => {
        release = resolve;
      });
      const importing = service.runInImportWorkspace(
        {
          cwd: root,
          ...(requested ? { requestedWorkspaceId: workspace.workspaceId } : {}),
        },
        async (target) => {
          expect(target.workspaceId).toBe(workspace.workspaceId);
          entered();
          await parked;
          return "loaded";
        },
      );
      await started;
      let archived = false;
      await activity.autoArchive(
        workspace.workspaceId,
        async () => {
          archived = true;
        },
        async () => {},
      );
      expect(archived).toBe(false);
      release();
      expect((await importing).value).toBe("loaded");
      await activity.autoArchive(
        workspace.workspaceId,
        async () => {
          archived = true;
        },
        async () => {},
      );
      expect(archived).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  },
);
