import os from "node:os";
import path from "node:path";
import { mkdtempSync, rmSync } from "node:fs";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import {
  createNoGitWorkspaceRuntimeSnapshot,
  createNoopWorkspaceGitService,
} from "../../test-utils/workspace-git-service-stub.js";
import {
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "../../workspace-registry.js";
import {
  createWorkspaceProvisioningService,
  type WorkspaceProvisioningService,
} from "./workspace-provisioning-service.js";
// Real file-backed registries + a fake git-service port (the only dependency that
// shells out to git in production). No module mocks — the service is exercised
// through the same interface its callers in session.ts use.
const logger = createTestLogger();
let tmpDir: string;
let gitRoots: Set<string>;
let gitBranches: Map<string, string | null>;
let checkoutFailure: Error | null;
let restoredMergedChangeRequestUrl: string | null;
let workspaceRegistry: FileBackedWorkspaceRegistry;
let projectRegistry: FileBackedProjectRegistry;
let provisioning: WorkspaceProvisioningService;
function gitService() {
  return createNoopWorkspaceGitService({
    peekSnapshot: () => null,
    getSnapshot: async (cwd: string) => {
      const snapshot = createNoGitWorkspaceRuntimeSnapshot(cwd);
      if (!restoredMergedChangeRequestUrl) return snapshot;
      return {
        ...snapshot,
        forge: {
          ...snapshot.forge,
          featuresEnabled: true,
          pullRequest: {
            url: restoredMergedChangeRequestUrl,
            title: "Merged change request",
            state: "merged",
            baseRefName: "main",
            headRefName: "workspace-archive-latch",
            isMerged: true,
          },
        },
      };
    },
    getCheckout: async (cwd: string) => {
      if (checkoutFailure) throw checkoutFailure;
      let worktreeRoot: string | null = null;
      for (const root of gitRoots) {
        if (
          (cwd === root || cwd.startsWith(`${root}${path.sep}`)) &&
          root.length > (worktreeRoot?.length ?? -1)
        ) {
          worktreeRoot = root;
        }
      }
      return {
        cwd,
        isGit: worktreeRoot !== null,
        currentBranch: worktreeRoot ? (gitBranches.get(worktreeRoot) ?? "main") : null,
        remoteUrl: null,
        worktreeRoot,
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      };
    },
  });
}
beforeEach(async () => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), "workspace-provisioning-"));
  gitRoots = new Set();
  gitBranches = new Map();
  checkoutFailure = null;
  restoredMergedChangeRequestUrl = null;
  workspaceRegistry = new FileBackedWorkspaceRegistry(
    path.join(tmpDir, "projects", "workspaces.json"),
    logger,
  );
  projectRegistry = new FileBackedProjectRegistry(
    path.join(tmpDir, "projects", "projects.json"),
    logger,
  );
  await workspaceRegistry.initialize();
  await projectRegistry.initialize();
  provisioning = createWorkspaceProvisioningService({
    paseoHome: tmpDir,
    workspaceRegistry,
    projectRegistry,
    workspaceGitService: gitService(),
    logger,
  });
});
afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});
test("createProjectForDirectory allocates a new project for an already registered root", async () => {
  const repo = path.join(tmpDir, "repo");
  gitRoots.add(repo);
  const first = await provisioning.createProjectForDirectory(repo);
  const second = await provisioning.createProjectForDirectory(repo);
  expect(first.rootPath).toBe(repo);
  expect(second.rootPath).toBe(repo);
  expect(second.projectId).not.toBe(first.projectId);
  expect(await projectRegistry.list()).toHaveLength(2);
});

test("first prompt survives explicit identity, metadata, and background provisioning", async () => {
  const project = await provisioning.createProjectForDirectory(tmpDir);
  const workspace = await provisioning.createWorkspaceForDirectory(
    tmpDir,
    "Short title",
    project.projectId,
    {
      workspaceId: "workspace-with-first-prompt",
      metadata: { owner: "integration" },
      background: true,
    },
    "  Full first user input for search  ",
  );

  expect(await workspaceRegistry.get(workspace.workspaceId)).toMatchObject({
    workspaceId: "workspace-with-first-prompt",
    firstPrompt: "Full first user input for search",
    title: "Short title",
    metadata: { owner: "integration" },
    background: true,
  });
});

test("creating a Workspace in a directoryless Project preserves its name and identity", async () => {
  const project = await projectRegistry.createDirectoryless({
    displayName: "结算助手机器人",
    timestamp: "2026-09-08T00:00:00.000Z",
  });
  const managedCwd = path.join(tmpDir, "projects", project.projectId);

  const workspace = await provisioning.createWorkspaceForDirectory(
    managedCwd,
    "飞书问题",
    project.projectId,
  );

  expect(workspace.projectId).toBe(project.projectId);
  expect(await projectRegistry.get(project.projectId)).toMatchObject({
    projectId: project.projectId,
    rootPath: null,
    displayName: "结算助手机器人",
  });
  expect(await projectRegistry.list()).toHaveLength(1);
});

test("managed Project source directory resolves to its directoryless Project without an explicit id", async () => {
  const project = await projectRegistry.createDirectoryless({
    displayName: "替身模式测试",
    timestamp: "2026-09-08T00:00:00.000Z",
  });
  const managedCwd = path.join(tmpDir, "projects", project.projectId);

  const workspace = await provisioning.createWorkspaceForDirectory(managedCwd, "飞书问题");

  expect(workspace.projectId).toBe(project.projectId);
  expect(await projectRegistry.list()).toEqual([project]);
});
