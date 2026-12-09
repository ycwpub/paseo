import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import {
  createPersistedProjectRecord,
  createPersistedWorkspaceRecord,
  FileBackedProjectRegistry,
  FileBackedWorkspaceRegistry,
} from "../workspace-registry.js";
import { archivePersistedWorkspaceRecord } from "../workspace-archive-service.js";
import { archiveProjectWorkspaceContents } from "./project-lifecycle-resources.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { ProjectLifecycleService, runProjectActivity } from "./project-lifecycle-service.js";
import { ProjectLifecycleSession } from "./project-lifecycle-session.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { SessionOutboundMessage } from "../messages.js";
import { runProjectWorkspaceLaunch } from "./project-lifecycle-admission.js";
import { removeProjectAgentRecordFiles } from "./project-lifecycle-resources.js";
import { resolveManagedProjectPath, resolveManagedWorkspacePath } from "./project-storage-paths.js";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "project-lifecycle-unit-"));
  roots.push(home);
  const logger = createTestLogger();
  const projects = new FileBackedProjectRegistry(path.join(home, "projects.json"), logger);
  const workspaces = new FileBackedWorkspaceRegistry(path.join(home, "workspaces.json"), logger);
  const agents = new AgentStorage(path.join(home, "agents"), logger);
  const timestamp = "2026-12-09T00:00:00.000Z";
  const project = createPersistedProjectRecord({
    projectId: "project",
    rootPath: path.join(home, "external"),
    kind: "non_git",
    displayName: "project",
    createdAt: timestamp,
    updatedAt: timestamp,
  });
  await projects.upsert(project);
  await mkdir(project.rootPath!);
  await writeFile(path.join(project.rootPath!, "keep"), "external");
  const managed = resolveManagedProjectPath(home, project.projectId);
  await mkdir(managed, { recursive: true });
  await writeFile(path.join(managed, "keep"), "project bytes");
  for (const [workspaceId, archivedAt] of [
    ["active", null],
    ["prior", timestamp],
  ] as const) {
    await workspaces.upsert(
      createPersistedWorkspaceRecord({
        workspaceId,
        projectId: project.projectId,
        cwd: project.rootPath!,
        kind: "directory",
        displayName: workspaceId,
        createdAt: timestamp,
        updatedAt: timestamp,
        archivedAt,
      }),
    );
    const workspacePath = resolveManagedWorkspacePath(home, project.projectId, workspaceId);
    await mkdir(workspacePath, { recursive: true });
    await writeFile(path.join(workspacePath, "keep"), `${workspaceId} bytes`);
    await agents.upsert({
      id: `agent-${workspaceId}`,
      provider: "codex",
      workspaceId,
      cwd: project.rootPath!,
      createdAt: timestamp,
      updatedAt: timestamp,
      archivedAt,
      labels: {},
      metadata: {},
      lastStatus: "closed",
      title: null,
    });
  }
  const stopped: string[] = [];
  const restored: string[] = [];
  const removed: string[] = [];
  const service = new ProjectLifecycleService({
    paseoHome: home,
    projects,
    workspaces,
    agents,
    withWorkspace: async (_id, run) => run(),
    archiveWorkspace: async (id, archivedAt) => {
      stopped.push(id);
      const agent = await agents.get(`agent-${id}`);
      if (agent) await agents.upsert({ ...agent, archivedAt });
      await archivePersistedWorkspaceRecord({
        workspaceId: id,
        archivedAt,
        workspaceRegistry: workspaces,
      });
    },
    restoreWorkspace: async (id, archivedAt) => {
      restored.push(id);
      await workspaces.update(id, (workspace) => ({ ...workspace, archivedAt: null }));
      const agent = await agents.get(`agent-${id}`);
      if (agent?.archivedAt === archivedAt) await agents.upsert({ ...agent, archivedAt: null });
    },
    stopWorkspace: async (id) => {
      stopped.push(id);
    },
    deleteAgent: async (id) => {
      removed.push(id);
      await agents.remove(id);
    },
    teardownWorkspace: async () => {},
    removeProjectIcon: async () => {},
  });
  return {
    home,
    projects,
    workspaces,
    agents,
    service,
    managed,
    project,
    stopped,
    restored,
    removed,
    logger,
  };
}

test("archive retains project and workspace bytes and restores only its own persisted manifest", async () => {
  const h = await fixture();
  expect(await h.service.archive("project")).toEqual(["active"]);
  const archived = new FileBackedProjectRegistry(path.join(h.home, "projects.json"), h.logger);
  expect((await archived.get("project"))?.archivedAt).toEqual(expect.any(String));
  expect(await readFile(path.join(h.managed, "keep"), "utf8")).toBe("project bytes");
  expect(
    await readFile(
      path.join(resolveManagedWorkspacePath(h.home, "project", "active"), "keep"),
      "utf8",
    ),
  ).toBe("active bytes");
  expect(await h.service.archive("project")).toEqual([]);
  expect(await h.service.restore("project")).toEqual(["active"]);
  expect(h.restored).toEqual(["active"]);
  expect((await h.workspaces.get("prior"))?.archivedAt).toBe("2026-12-09T00:00:00.000Z");
  expect((await h.agents.get("agent-prior"))?.archivedAt).toBe("2026-12-09T00:00:00.000Z");
  expect((await archived.list()).length).toBe(1);
  const readback = new FileBackedProjectRegistry(path.join(h.home, "projects.json"), h.logger);
  expect((await readback.get("project"))?.archivedAt).toBeNull();
});

test("delete stops archived resources, removes every workspace and agent record, and preserves external roots", async () => {
  const h = await fixture();
  h.projects.subscribeToMutations(async (mutation) => {
    if (mutation.kind !== "remove") return;
    expect(await h.workspaces.listAll()).toEqual([]);
    expect(await h.agents.listAll()).toEqual([]);
    expect(existsSync(h.managed)).toBe(false);
  });
  expect(await h.service.remove("project")).toEqual(["active", "prior"]);
  expect(h.stopped).toEqual(["active", "prior"]);
  expect(h.removed).toEqual(["agent-active", "agent-prior"]);
  expect(await readFile(path.join(h.project.rootPath!, "keep"), "utf8")).toBe("external");
  const workspaces = new FileBackedWorkspaceRegistry(
    path.join(h.home, "workspaces.json"),
    h.logger,
  );
  expect(await workspaces.listAll()).toEqual([]);
  const agents = new AgentStorage(path.join(h.home, "agents"), h.logger);
  expect(await agents.listAll()).toEqual([]);
  expect(await h.projects.get("project")).toBeNull();
});

test("empty projects archive and restore", async () => {
  const h = await fixture();
  await h.workspaces.remove("active");
  await h.workspaces.remove("prior");
  expect(await h.service.archive("project")).toEqual([]);
  expect((await h.projects.get("project"))?.archivedAt).toEqual(expect.any(String));
  expect(await h.service.restore("project")).toEqual([]);
  expect((await h.projects.get("project"))?.archivedAt).toBeNull();
});

test("children prevent deletion and active children prevent archive before any teardown", async () => {
  const h = await fixture();
  await h.projects.upsert({ ...h.project, projectId: "child", parentProjectId: "project" });
  await expect(h.service.archive("project")).rejects.toThrow();
  await expect(h.service.remove("project")).rejects.toThrow();
  expect(h.stopped).toEqual([]);
  expect(existsSync(h.managed)).toBe(true);
  await h.projects.archive("child", "2026-12-09T01:00:00.000Z");
  await expect(h.service.archive("project")).resolves.toEqual(["active"]);
  await expect(h.service.remove("project")).rejects.toThrow();
});

test("stop failure preserves all records and bytes for retry", async () => {
  const h = await fixture();
  vi.spyOn(h.service.dependencies, "stopWorkspace").mockRejectedValue(new Error("stop failed"));
  await expect(h.service.remove("project")).rejects.toThrow("stop failed");
  expect(await h.projects.get("project")).not.toBeNull();
  expect(await h.workspaces.listAll()).toHaveLength(2);
  expect(await h.agents.listAll()).toHaveLength(2);
  expect(existsSync(h.managed)).toBe(true);
});

test("project operations serialize across service instances sharing a registry", async () => {
  const h = await fixture();
  const sibling = new ProjectLifecycleService(h.service.dependencies);
  await Promise.all([h.service.archive("project"), sibling.restore("project")]);
  expect((await h.projects.get("project"))?.archivedAt).toBeNull();
  expect((await h.workspaces.get("active"))?.archivedAt).toBeNull();
  expect(h.stopped).toEqual(["active"]);
  expect(h.restored).toEqual(["active"]);
});

test("strict workspace archive rejects terminal teardown failure", async () => {
  await expect(
    archiveProjectWorkspaceContents(
      {
        agentManager: {
          listAgents: () => [],
          getAgent: () => undefined,
          archiveAgent: vi.fn(),
          archiveSnapshot: vi.fn(),
        },
        agentStorage: { listByWorkspace: async () => [] },
        killTerminalsForWorkspace: async () => {
          throw new Error("terminal alive");
        },
      },
      "w",
      "2026-12-09T00:00:00.000Z",
    ),
  ).rejects.toThrow("terminal alive");
});

test("restoring a child requires restoring its archived parent first", async () => {
  const h = await fixture();
  await h.projects.upsert({ ...h.project, projectId: "child", parentProjectId: "project" });
  await h.service.archive("child");
  await h.service.archive("project");
  await expect(h.service.restore("child")).rejects.toThrow("父");
  expect((await h.projects.get("child"))?.archivedAt).toEqual(expect.any(String));
  await h.service.restore("project");
  await expect(h.service.restore("child")).resolves.toEqual([]);
});

test("a partial restore retries its owned workspace even after the workspace stamp is cleared", async () => {
  const h = await fixture();
  await h.service.archive("project");
  const restore = h.service.dependencies.restoreWorkspace;
  vi.spyOn(h.service.dependencies, "restoreWorkspace").mockImplementationOnce(async (id) => {
    await h.workspaces.update(id, (workspace) => ({ ...workspace, archivedAt: null }));
    throw new Error("agent write failed");
  });
  await expect(h.service.restore("project")).rejects.toThrow("agent write failed");
  expect((await h.projects.get("project"))?.lifecycleArchive).toBeDefined();
  h.service.dependencies.restoreWorkspace = restore;
  expect(await h.service.restore("project")).toEqual(["active"]);
  expect((await h.agents.get("agent-active"))?.archivedAt).toBeNull();
});

test("archive waits for admitted creation and rejects new activity until restore", async () => {
  const h = await fixture();
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const creation = runProjectActivity(h.projects, "project", async () => {
    entered();
    await wait;
    await h.workspaces.upsert({
      ...(await h.workspaces.get("active"))!,
      workspaceId: "late",
    });
  });
  await started;
  const archive = h.service.archive("project");
  await expect(runProjectActivity(h.projects, "project", async () => {})).rejects.toThrow();
  release();
  await creation;
  expect(await archive).toEqual(["active", "late"]);
  await expect(runProjectActivity(h.projects, "project", async () => {})).rejects.toThrow();
  await h.service.restore("project");
  await expect(runProjectActivity(h.projects, "project", async () => {})).resolves.toBeUndefined();
  await h.service.remove("project");
  await expect(runProjectActivity(h.projects, "project", async () => {})).rejects.toThrow();
});

test("detached callbacks cannot reuse a finished activity reservation during delete", async () => {
  const h = await fixture();
  let detached!: () => Promise<void>;
  const bypassed = async () => {
    throw new Error("bypassed reservation");
  };
  await runProjectActivity(h.projects, "project", async () => {
    const { AsyncResource } = await import("node:async_hooks");
    detached = AsyncResource.bind(() => runProjectActivity(h.projects, "project", bypassed));
  });
  let release!: () => void;
  const stopped = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.spyOn(h.service.dependencies, "stopWorkspace").mockImplementation(async () => stopped);
  const removal = h.service.remove("project");
  await expect(detached()).rejects.toThrow("正在");
  release();
  await removal;
});

test("restoring a child holds the parent admission until it is active", async () => {
  const h = await fixture();
  await h.projects.upsert({ ...h.project, projectId: "child", parentProjectId: "project" });
  await h.workspaces.upsert({ ...(await h.workspaces.get("active"))!, projectId: "child" });
  await h.service.archive("child");
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const started = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const restore = h.service.dependencies.restoreWorkspace;
  vi.spyOn(h.service.dependencies, "restoreWorkspace").mockImplementation(async (id, stamp) => {
    entered();
    await wait;
    await restore(id, stamp);
  });
  const restoring = h.service.restore("child");
  await started;
  const archiving = h.service.archive("project");
  release();
  await restoring;
  await expect(archiving).rejects.toThrow("子");
  expect((await h.projects.get("project"))?.archivedAt).toBeNull();
});

function sessionAdapter(
  h: Awaited<ReturnType<typeof fixture>>,
  overrides: {
    stopSetup?: (id: string) => Promise<void>;
    unarchiveSnapshot?: (id: string) => Promise<void>;
    killTerminals?: (id: string) => Promise<void>;
  } = {},
) {
  const emitted: SessionOutboundMessage[] = [];
  const adapter = new ProjectLifecycleSession({
    paseoHome: h.home,
    projects: h.projects,
    workspaces: h.workspaces,
    agents: h.agents,
    manager: {
      listAgents: () => [],
      getAgent: () => null,
      flush: async () => {},
      unarchiveSnapshot: overrides.unarchiveSnapshot ?? (async () => {}),
      archiveSnapshot: async () => {},
      closeAgent: async () => {},
      deleteAgentState: async () => {},
      notifyAgentRemoved: () => {},
    } as unknown as AgentManager,
    withWorkspace: async (_id, run) => run(),
    markArchiving: () => {},
    clearArchiving: () => {},
    publish: async () => {},
    stopSetup: overrides.stopSetup ?? (async () => {}),
    killTerminals: overrides.killTerminals ?? (async () => {}),
    teardownWorkspace: async () => {},
    removeProjectIcon: async () => {},
    isDirectory: async () => true,
    emit: (message) => emitted.push(message),
  });
  return { adapter, emitted };
}

test("failed Agent restore releases its publication token so a retry can publish", async () => {
  const h = await fixture();
  await h.service.archive("project");
  const unarchiveSnapshot = vi
    .fn()
    .mockRejectedValueOnce(new Error("write failed"))
    .mockResolvedValue(undefined);
  const { adapter, emitted } = sessionAdapter(h, { unarchiveSnapshot });
  await adapter.handle({
    type: "project.restore.request",
    projectId: "project",
    requestId: "first",
  });
  expect((await h.workspaces.listActive()).map((workspace) => workspace.workspaceId)).not.toContain(
    "active",
  );
  expect(h.workspaces.isBroadcastDeferred("active")).toBe(false);
  await adapter.handle({
    type: "project.restore.request",
    projectId: "project",
    requestId: "retry",
  });
  expect(h.workspaces.isBroadcastDeferred("active")).toBe(false);
  expect(emitted.at(-1)).toMatchObject({ payload: { accepted: true } });
});

test.each(["archive", "remove"] as const)(
  "%s waits for setup shutdown before changing durable records",
  async (operation) => {
    const h = await fixture();
    let release!: () => void;
    const stopped = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const killTerminals = vi.fn(async () => {});
    const { adapter } = sessionAdapter(h, {
      stopSetup: async () => {
        entered();
        await stopped;
      },
      killTerminals,
    });
    const pending = adapter.handle({
      type: `project.${operation}.request`,
      projectId: "project",
      requestId: "r",
    });
    await started;
    await new Promise((resolve) => setImmediate(resolve));
    expect(killTerminals).not.toHaveBeenCalled();
    expect((await h.workspaces.get("active"))?.archivedAt).toBeNull();
    expect(await h.projects.get("project")).not.toBeNull();
    release();
    await pending;
  },
);

test("workspace launch admission rejects missing, archived, and deleted ownership", async () => {
  const h = await fixture();
  const launch = vi.fn(async () => "started");
  await expect(
    runProjectWorkspaceLaunch(h.projects, h.workspaces, "missing", launch),
  ).rejects.toThrow();
  await expect(
    runProjectWorkspaceLaunch(h.projects, h.workspaces, "prior", launch),
  ).rejects.toThrow();
  expect(launch).not.toHaveBeenCalled();
  expect(await runProjectWorkspaceLaunch(h.projects, h.workspaces, "active", launch)).toBe(
    "started",
  );
  await h.service.archive("project");
  await expect(
    runProjectWorkspaceLaunch(h.projects, h.workspaces, "active", launch),
  ).rejects.toThrow();
  await h.service.remove("project");
  await expect(
    runProjectWorkspaceLaunch(h.projects, h.workspaces, "active", launch),
  ).rejects.toThrow();
  expect(launch).toHaveBeenCalledTimes(1);
});

test("Agent record cleanup removes root and nested history records but preserves siblings", async () => {
  const h = await fixture();
  const root = path.join(h.home, "agents");
  await mkdir(path.join(root, "legacy"), { recursive: true });
  await writeFile(path.join(root, "agent-active.json"), "{}");
  await writeFile(path.join(root, "legacy", "agent-active.json"), "{}");
  await writeFile(path.join(root, "legacy", "other.json"), "{}");
  await removeProjectAgentRecordFiles(h.home, "agent-active");
  expect(existsSync(path.join(root, "agent-active.json"))).toBe(false);
  expect(existsSync(path.join(root, "legacy", "agent-active.json"))).toBe(false);
  expect(await readFile(path.join(root, "legacy", "other.json"), "utf8")).toBe("{}");
});
