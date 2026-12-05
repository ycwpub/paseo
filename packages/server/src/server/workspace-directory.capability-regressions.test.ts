import { describe, expect, test } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { WorkspaceDirectory, type WorkspaceDirectoryDeps } from "./workspace-directory.js";
import type { PersistedProjectRecord, PersistedWorkspaceRecord } from "./workspace-registry.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  resolveWorkspaceDisplayName,
} from "./workspace-registry.js";
const NOW = "2026-03-01T12:00:00.000Z";
describe("WorkspaceDirectory empty projects", () => {
  function makeDirectory(input: {
    projects: PersistedProjectRecord[];
    workspaces: PersistedWorkspaceRecord[];
    deps?: Partial<WorkspaceDirectoryDeps>;
  }): WorkspaceDirectory {
    return new WorkspaceDirectory({
      logger: createTestLogger(),
      projectRegistry: { list: async () => input.projects },
      workspaceRegistry: {
        listActive: async () => input.workspaces.filter((workspace) => !workspace.archivedAt),
        get: async (id) =>
          input.workspaces.find((workspace) => workspace.workspaceId === id) ?? null,
      },
      getArchivingAt: () => null,
      listAgentPayloads: async () => [],
      workspaceLastUserMessageTimes: async () => new Map(),
      listProviderSubagentActivity: async () => [],
      listTerminalActivityContributions: async () => [],
      isProviderVisibleToClient: () => true,
      resolveWorkspaceName: (workspace) => resolveWorkspaceDisplayName(workspace),
      buildWorkspaceDescriptor: async ({ workspace }) => ({
        id: workspace.workspaceId,
        projectId: workspace.projectId,
        projectDisplayName: "project",
        projectCustomName: null,
        projectRootPath: "/workspace/project",
        workspaceDirectory: workspace.cwd,
        projectKind: "non_git",
        workspaceKind: workspace.kind,
        background: workspace.background,
        name: workspace.displayName,
        archivingAt: null,
        status: "done",
        statusEnteredAt: null,
        activityAt: null,
        diffStat: null,
        scripts: [],
        gitRuntime: null,
        githubRuntime: null,
      }),
      ...input.deps,
    });
  }
  function project(
    input: Partial<PersistedProjectRecord> & {
      projectId: string;
    },
  ) {
    return createPersistedProjectRecord({
      rootPath: `/workspace/${input.projectId}`,
      kind: "non_git",
      displayName: input.projectId,
      customName: null,
      createdAt: NOW,
      updatedAt: NOW,
      archivedAt: null,
      ...input,
    });
  }
  test("surfaces a directoryless project without inventing a filesystem path", async () => {
    const directory = makeDirectory({
      projects: [project({ projectId: "planning", rootPath: null, customName: "Planning" })],
      workspaces: [],
    });
    const result = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "r-directoryless",
    });
    expect(result.emptyProjects).toEqual([
      expect.objectContaining({
        projectId: "planning",
        projectDisplayName: "Planning",
        projectRootPath: "",
        projectDirectoryless: true,
      }),
    ]);
  });

  test("preserves parent project identity in fallback descriptors", async () => {
    const directory = makeDirectory({
      projects: [project({ projectId: "planning", rootPath: null, parentProjectId: "parent" })],
      workspaces: [],
    });
    expect(await directory.listEmptyProjects()).toEqual([
      {
        projectId: "planning",
        projectKey: undefined,
        projectDisplayName: "planning",
        projectCustomName: null,
        projectCustomIconRevision: null,
        projectRootPath: "",
        projectKind: "non_git",
        parentProjectId: "parent",
        projectDirectoryless: true,
      },
    ]);
  });

  test("awaits custom empty project descriptors with background and project filters", async () => {
    const planning = project({ projectId: "planning", rootPath: null, parentProjectId: "parent" });
    const expected = {
      projectId: "planning",
      projectDisplayName: "Resolved planning",
      projectRootPath: "",
      projectKind: planning.kind,
      projectDirectoryless: true,
      parentProjectId: "parent",
    };
    const builtIds: string[] = [];
    const directory = makeDirectory({
      projects: [planning, project({ projectId: "other" })],
      workspaces: [
        createPersistedWorkspaceRecord({
          workspaceId: "background",
          projectId: "planning",
          cwd: "/workspace/background",
          kind: "directory",
          displayName: "helper",
          background: true,
          createdAt: NOW,
          updatedAt: NOW,
        }),
      ],
      deps: {
        buildProjectDescriptor: async (record) => {
          await Promise.resolve();
          builtIds.push(record.projectId);
          return record.projectId === "planning"
            ? expected
            : {
                projectId: record.projectId,
                projectDisplayName: "Resolved other",
                projectRootPath: "/workspace/other",
                projectKind: record.kind,
              };
        },
      },
    });
    const result = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "async-filter",
      filter: { projectId: "planning" },
    });
    expect(result.entries).toEqual([]);
    expect(result.emptyProjects).toEqual([expected]);
    expect(builtIds).toEqual(["planning", "other"]);

    builtIds.length = 0;
    expect(await directory.listEmptyProjects()).toEqual([
      expected,
      {
        projectId: "other",
        projectDisplayName: "Resolved other",
        projectRootPath: "/workspace/other",
        projectKind: "non_git",
      },
    ]);
    expect(builtIds).toEqual(["planning", "other"]);

    builtIds.length = 0;
    const shown = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "async-background",
      filter: { projectId: "planning", includeBackground: true },
    });
    expect(shown.entries.map((entry) => entry.id)).toEqual(["background"]);
    expect(shown.emptyProjects).toEqual([]);
    expect(builtIds).toEqual(["other"]);
    expect(await directory.listEmptyProjects({ includeBackground: true })).toEqual([
      {
        projectId: "other",
        projectDisplayName: "Resolved other",
        projectRootPath: "/workspace/other",
        projectKind: "non_git",
      },
    ]);
  });

  test("propagates asynchronous project descriptor failures", async () => {
    const failure = new Error("Project descriptor failed");
    const directory = makeDirectory({
      projects: [project({ projectId: "planning", rootPath: null })],
      workspaces: [],
      deps: {
        buildProjectDescriptor: async () => {
          throw failure;
        },
      },
    });
    await expect(directory.listEmptyProjects()).rejects.toBe(failure);
    await expect(
      directory.listFetchEntries({
        type: "fetch_workspaces_request",
        requestId: "async-failure",
      }),
    ).rejects.toBe(failure);
  });

  test("builds asynchronous empty project descriptors only on the first page", async () => {
    const builtIds: string[] = [];
    const directory = makeDirectory({
      projects: [
        project({ projectId: "active" }),
        project({ projectId: "planning", rootPath: null }),
      ],
      workspaces: ["a", "b"].map((id) =>
        createPersistedWorkspaceRecord({
          workspaceId: id,
          projectId: "active",
          cwd: `/workspace/${id}`,
          kind: "directory",
          displayName: id,
          createdAt: NOW,
          updatedAt: NOW,
        }),
      ),
      deps: {
        buildProjectDescriptor: async (record) => {
          await Promise.resolve();
          builtIds.push(record.projectId);
          return {
            projectId: record.projectId,
            projectDisplayName: "Resolved planning",
            projectRootPath: "",
            projectKind: record.kind,
            projectDirectoryless: true,
          };
        },
      },
    });
    const first = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "first",
      page: { limit: 1 },
    });
    expect(first.entries.map((entry) => entry.id)).toEqual(["a"]);
    expect(first.pageInfo.hasMore).toBe(true);
    expect(first.emptyProjects).toEqual([
      {
        projectId: "planning",
        projectDisplayName: "Resolved planning",
        projectRootPath: "",
        projectKind: "non_git",
        projectDirectoryless: true,
      },
    ]);
    const cursor = first.pageInfo.nextCursor;
    if (cursor === null) {
      throw new Error("Missing pagination cursor");
    }
    const second = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "second",
      page: { limit: 1, cursor },
    });
    expect(second.entries.map((entry) => entry.id)).toEqual(["b"]);
    expect(second.pageInfo.hasMore).toBe(false);
    expect(second.emptyProjects).toEqual([]);
    expect(builtIds).toEqual(["planning"]);
  });

  test("scoped reads exclude deferred and archived records and preserve prompt and archiving data", async () => {
    const workspaces = ["active", "deferred", "archived", "archived-project"].map((id) =>
      createPersistedWorkspaceRecord({
        workspaceId: id,
        projectId: id === "archived-project" ? "archived" : "planning",
        cwd: `/workspace/${id}`,
        kind: "directory",
        displayName: id,
        createdAt: NOW,
        updatedAt: NOW,
        archivedAt: id === "archived" ? NOW : null,
      }),
    );
    const readIds: string[] = [];
    const agentScopes: string[][] = [];
    const promptScopes: string[][] = [];
    const requestedIds = ["active", "deferred", "archived", "archived-project", "missing"];
    const directory = makeDirectory({
      projects: [
        project({ projectId: "planning", rootPath: null }),
        project({ projectId: "archived", archivedAt: NOW }),
      ],
      workspaces,
      deps: {
        workspaceRegistry: {
          listActive: async () => {
            throw new Error("Scoped read enumerated workspace history");
          },
          get: async (id) => {
            readIds.push(id);
            return workspaces.find((workspace) => workspace.workspaceId === id) ?? null;
          },
          isPublicationDeferred: (id) => id === "deferred",
        },
        getArchivingAt: () => "2026-03-02T12:00:00.000Z",
        listAgentPayloads: async (ids) => {
          agentScopes.push(Array.from(ids ?? []));
          return [];
        },
        workspaceLastUserMessageTimes: async (ids) => {
          promptScopes.push(Array.from(ids ?? []));
          return new Map([["active", "2026-03-02T00:00:00.000Z"]]);
        },
      },
    });
    const descriptors = await directory.buildDescriptorMap({
      workspaceIds: new Set(requestedIds).values(),
      includeGitData: false,
    });
    expect([...descriptors.keys()]).toEqual(["active"]);
    expect(readIds).toEqual(requestedIds);
    expect(agentScopes).toEqual([requestedIds]);
    expect(promptScopes).toEqual([requestedIds]);
    expect(descriptors.get("active")).toMatchObject({
      createdAt: NOW,
      archivingAt: "2026-03-02T12:00:00.000Z",
      lastUserMessageAt: "2026-03-02T00:00:00.000Z",
      status: "done",
    });

    readIds.length = 0;
    agentScopes.length = 0;
    promptScopes.length = 0;
    expect(await directory.buildDescriptorMap({ workspaceIds: [], includeGitData: false })).toEqual(
      new Map(),
    );
    expect(readIds).toEqual([]);
    expect(agentScopes).toEqual([]);
    expect(promptScopes).toEqual([]);
    expect(
      await directory.buildDescriptorMap({ workspaceIds: ["deferred"], includeGitData: false }),
    ).toEqual(new Map());
    expect(readIds).toEqual(["deferred"]);
    expect(agentScopes).toEqual([]);
    expect(promptScopes).toEqual([]);
  });

  test("deferred workspaces stay absent from listings and observation without hiding background targets", async () => {
    const workspaces = ["deferred", "background"].map((id) =>
      createPersistedWorkspaceRecord({
        workspaceId: id,
        projectId: id,
        cwd: `/workspace/${id}`,
        kind: "directory",
        displayName: id,
        background: id === "background",
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    const directory = makeDirectory({
      projects: [
        project({ projectId: "deferred", rootPath: null, parentProjectId: "parent" }),
        project({ projectId: "background" }),
      ],
      workspaces,
      deps: {
        workspaceRegistry: {
          listActive: async () => workspaces,
          get: async (id) => workspaces.find((workspace) => workspace.workspaceId === id) ?? null,
          isPublicationDeferred: (id) => id === "deferred",
        },
      },
    });
    const result = await directory.listFetchEntries({
      type: "fetch_workspaces_request",
      requestId: "deferred",
      filter: { includeBackground: true },
    });
    expect(result.entries.map((entry) => entry.id)).toEqual(["background"]);
    expect(result.emptyProjects).toEqual([
      expect.objectContaining({
        projectId: "deferred",
        parentProjectId: "parent",
        projectRootPath: "",
        projectDirectoryless: true,
      }),
    ]);
    expect(await directory.listObservationTargets()).toEqual([
      {
        id: "background",
        workspaceDirectory: "/workspace/background",
        workspaceKind: "directory",
      },
    ]);
  });
});
