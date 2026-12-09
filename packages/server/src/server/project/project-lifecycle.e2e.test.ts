import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import {
  CodexAppServerAgentClient,
  findDefaultCodexBinary,
} from "../agent/providers/codex-app-server-agent.js";
import { spawnProcess } from "../../utils/spawn.js";
import { resolveManagedProjectPath, resolveManagedWorkspacePath } from "./project-storage-paths.js";

const contexts: DaemonTestContext[] = [];
const roots: string[] = [];

afterEach(async () => {
  for (const context of contexts.splice(0)) await context.cleanup();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

async function fixture(options?: Parameters<typeof createDaemonTestContext>[0]) {
  const context = await createDaemonTestContext(options);
  contexts.push(context);
  const root = await mkdtemp(path.join(os.tmpdir(), "project-lifecycle-rpc-"));
  roots.push(root);
  const external = path.join(root, "external");
  await mkdir(external);
  await writeFile(path.join(external, "keep.txt"), "external repository remains");
  const result = await context.client.addProject(external);
  if (!result.project) throw new Error(result.error ?? "Project creation failed");
  const projectId = result.project.projectId;
  const managed = resolveManagedProjectPath(context.daemon.paseoHome, projectId);
  await mkdir(managed, { recursive: true });
  await writeFile(path.join(managed, "keep.txt"), "managed project bytes");
  return { ...context, root, external, managed, projectId };
}

async function createWorkspace(
  client: DaemonClient,
  projectId: string,
  external: string,
  title: string,
) {
  const result = await client.createWorkspace({
    source: { kind: "directory", path: external, projectId },
    title,
  });
  if (!result.workspace) throw new Error(result.error ?? "Workspace creation failed");
  return result.workspace.id;
}

async function createProcessTerminal(
  client: DaemonClient,
  cwd: string,
  workspaceId: string,
  pidPath: string,
) {
  const result = await client.createTerminal(cwd, "生命周期进程验收", undefined, {
    workspaceId,
    command: process.execPath,
    args: [
      "-e",
      "require('node:fs').writeFileSync(process.argv[1],String(process.pid));setInterval(()=>{},1000)",
      pidPath,
    ],
  });
  if (!result.terminal) throw new Error(result.error ?? "Terminal creation failed");
  await expect.poll(() => existsSync(pidPath)).toBe(true);
  const pid = Number(await readFile(pidPath, "utf8"));
  expect(isAlive(pid)).toBe(true);
  return { id: result.terminal.id, pid };
}

function isAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ESRCH") return false;
    throw error;
  }
}

async function storedWorkspaces(home: string) {
  return JSON.parse(await readFile(path.join(home, "projects/workspaces.json"), "utf8")) as Array<{
    workspaceId: string;
    archivedAt: string | null;
  }>;
}

test("RPC archive preserves bytes and restores only this project's archive; delete removes all history and stops terminal processes", async () => {
  const h = await fixture();
  const activeId = await createWorkspace(h.client, h.projectId, h.external, "活动工作区");
  const workspaceBytes = path.join(
    resolveManagedWorkspacePath(h.daemon.paseoHome, h.projectId, activeId),
    "workspace.txt",
  );
  await mkdir(path.dirname(workspaceBytes), { recursive: true });
  await writeFile(workspaceBytes, "workspace bytes survive project archival");
  const previousId = await createWorkspace(h.client, h.projectId, h.external, "已归档工作区");
  const activeAgent = await h.client.createAgent({
    provider: "codex",
    cwd: h.external,
    workspaceId: activeId,
    title: "活动 Agent",
  });
  const previousAgent = await h.client.createAgent({
    provider: "codex",
    cwd: h.external,
    workspaceId: previousId,
    title: "此前归档的 Agent",
  });
  await h.client.archiveWorkspace(previousId);
  const previousStamp = (await h.daemon.daemon.agentStorage.get(previousAgent.id))?.archivedAt;
  const terminal = await createProcessTerminal(
    h.client,
    h.external,
    activeId,
    path.join(h.root, "archive-terminal.pid"),
  );
  const observer = new DaemonClient({ url: `ws://127.0.0.1:${h.daemon.port}/ws` });
  await observer.connect();
  const updates: string[] = [];
  const observation = observer.observeEvents(["project.update"]);
  const unsubscribe = observer.on("project.update", ({ payload }) => {
    const projectId = payload.kind === "upsert" ? payload.project.projectId : payload.projectId;
    if (projectId === h.projectId) updates.push(payload.kind);
  });
  await observation.ready;
  try {
    await h.client.archiveProject(h.projectId);
    expect(await readFile(path.join(h.managed, "keep.txt"), "utf8")).toBe("managed project bytes");
    expect(await readFile(workspaceBytes, "utf8")).toBe("workspace bytes survive project archival");
    await expect.poll(() => isAlive(terminal.pid)).toBe(false);
    expect((await h.client.listTerminals(h.external)).terminals).toEqual([]);
    expect((await h.daemon.daemon.agentStorage.get(activeAgent.id))?.archivedAt).toBeTruthy();
    expect(
      (await h.client.listProjects()).projects.some((project) => project.projectId === h.projectId),
    ).toBe(false);
    const archivedProject = (await h.client.listProjects({ includeArchived: true })).projects.find(
      (project) => project.projectId === h.projectId,
    );
    expect(archivedProject?.projectArchivedAt).toBeTruthy();
    expect((await h.client.fetchWorkspaces()).entries).toEqual([]);
    await expect.poll(() => updates.includes("upsert")).toBe(true);

    await h.client.restoreProject(h.projectId);
    const restored = (await h.client.fetchWorkspaces()).entries.map((workspace) => workspace.id);
    expect(restored).toContain(activeId);
    expect(restored).not.toContain(previousId);
    expect((await h.daemon.daemon.agentStorage.get(activeAgent.id))?.archivedAt).toBeFalsy();
    expect((await h.daemon.daemon.agentStorage.get(previousAgent.id))?.archivedAt).toBe(
      previousStamp,
    );
    expect(await readFile(path.join(h.managed, "keep.txt"), "utf8")).toBe("managed project bytes");
    expect(await readFile(workspaceBytes, "utf8")).toBe("workspace bytes survive project archival");

    const deleteTerminal = await createProcessTerminal(
      h.client,
      h.external,
      activeId,
      path.join(h.root, "delete-terminal.pid"),
    );
    await h.client.removeProject(h.projectId);
    await expect.poll(() => isAlive(deleteTerminal.pid)).toBe(false);
    expect(existsSync(h.managed)).toBe(false);
    expect(
      (await h.client.listProjects()).projects.some((project) => project.projectId === h.projectId),
    ).toBe(false);
    expect(await h.daemon.daemon.agentStorage.get(activeAgent.id)).toBeNull();
    expect(await h.daemon.daemon.agentStorage.get(previousAgent.id)).toBeNull();
    expect(
      (await storedWorkspaces(h.daemon.paseoHome)).some((workspace) =>
        [activeId, previousId].includes(workspace.workspaceId),
      ),
    ).toBe(false);
    const agentRecords = await readdir(path.join(h.daemon.paseoHome, "agents"), {
      recursive: true,
    });
    expect(
      agentRecords.some(
        (filename) =>
          filename.endsWith(`${activeAgent.id}.json`) ||
          filename.endsWith(`${previousAgent.id}.json`),
      ),
    ).toBe(false);
    expect(await readFile(path.join(h.external, "keep.txt"), "utf8")).toBe(
      "external repository remains",
    );
    await expect(h.client.restoreProject(h.projectId)).rejects.toThrow();
  } finally {
    unsubscribe();
    await observation.release();
    await observer.close();
  }
}, 60_000);

test("empty project archive remains in project history and supports restore and permanent deletion", async () => {
  const h = await fixture();
  await h.client.archiveProject(h.projectId);
  expect(
    (await h.client.listProjects({ includeArchived: true })).projects.find(
      (project) => project.projectId === h.projectId,
    )?.projectArchivedAt,
  ).toBeTruthy();
  expect(await readFile(path.join(h.managed, "keep.txt"), "utf8")).toBe("managed project bytes");
  await h.client.restoreProject(h.projectId);
  expect(
    (await h.client.listProjects()).projects.find((project) => project.projectId === h.projectId)
      ?.projectArchivedAt,
  ).toBeFalsy();
  await h.client.archiveProject(h.projectId);
  await h.client.removeProject(h.projectId);
  expect(existsSync(h.managed)).toBe(false);
});

test("deleting an archived project also stops a remaining process attached to an archived workspace", async () => {
  const h = await fixture();
  const workspaceId = await createWorkspace(h.client, h.projectId, h.external, "归档资源");
  const pidPath = path.join(h.root, "archived-terminal.pid");
  const terminal = await createProcessTerminal(h.client, h.external, workspaceId, pidPath);
  // Simulate a historical worker that reported teardown while its process remained.
  const historicalStop = vi
    .spyOn(h.daemon.daemon.terminalManager, "killTerminalAndWait")
    .mockResolvedValueOnce(undefined);
  try {
    await h.client.archiveProject(h.projectId);
  } finally {
    historicalStop.mockRestore();
  }
  expect(isAlive(terminal.pid)).toBe(true);
  await expect(
    h.client.createTerminal(h.external, "拒绝新进程", undefined, {
      workspaceId,
      command: process.execPath,
      args: ["-e", ""],
    }),
  ).resolves.toMatchObject({
    terminal: null,
    error: expect.any(String),
  });
  await h.client.removeProject(h.projectId);
  await expect.poll(() => isAlive(terminal.pid)).toBe(false);
  expect(h.daemon.daemon.terminalManager.getTerminal(terminal.id)).toBeUndefined();
  expect(
    (await storedWorkspaces(h.daemon.paseoHome)).some(
      (workspace) => workspace.workspaceId === workspaceId,
    ),
  ).toBe(false);
  expect(existsSync(h.managed)).toBe(false);
});

test("deletion rejects parent projects with child projects and preserves their data", async () => {
  const h = await fixture();
  const child = await h.client.createDirectorylessProject({
    name: "子项目",
    parentProjectId: h.projectId,
  });
  if (!child.project) throw new Error(child.error ?? "Child creation failed");
  await expect(h.client.removeProject(h.projectId)).rejects.toThrow(/child|子\s*(?:项目|Project)/);
  expect(await readFile(path.join(h.managed, "keep.txt"), "utf8")).toBe("managed project bytes");
  expect(
    (await h.client.listProjects()).projects.some(
      (project) => project.projectId === child.project!.projectId,
    ),
  ).toBe(true);
  await h.client.removeProject(child.project.projectId);
  await h.client.removeProject(h.projectId);
  expect(existsSync(h.managed)).toBe(false);
});

test.runIf(process.env.PASEO_REAL_PROJECT_AGENT === "1")(
  "archive and delete stop real Codex app-server processes owned by the project",
  async () => {
    const binary = await findDefaultCodexBinary();
    if (!binary) throw new Error("Codex executable missing");
    const pids: number[] = [];
    const codex = new CodexAppServerAgentClient(pino({ level: "silent" }), undefined, {
      appServerProcess: {
        resolvePrefix: async () => ({ command: binary, args: [] }),
        spawn: ({ command, args, options }) => {
          const child = spawnProcess(command, args, options);
          if (child.pid) pids.push(child.pid);
          return child;
        },
      },
    });
    const h = await fixture({ agentClients: { codex } });
    const workspaceId = await createWorkspace(h.client, h.projectId, h.external, "真实 Codex");
    const agent = await h.client.createAgent({
      provider: "codex",
      modeId: "auto",
      cwd: h.external,
      workspaceId,
      title: "真实生命周期验收",
    });
    await expect.poll(() => pids.length, { timeout: 20_000 }).toBeGreaterThan(0);
    expect(pids.some(isAlive)).toBe(true);
    await h.client.archiveProject(h.projectId);
    await expect.poll(() => pids.some(isAlive), { timeout: 10_000 }).toBe(false);
    expect((await h.daemon.daemon.agentStorage.get(agent.id))?.archivedAt).toBeTruthy();
    await h.client.restoreProject(h.projectId);
    const secondAgent = await h.client.createAgent({
      provider: "codex",
      modeId: "auto",
      cwd: h.external,
      workspaceId,
      title: "删除前的真实 Agent",
    });
    await expect.poll(() => pids.some(isAlive), { timeout: 20_000 }).toBe(true);
    await h.client.removeProject(h.projectId);
    await expect.poll(() => pids.some(isAlive), { timeout: 10_000 }).toBe(false);
    expect(await h.daemon.daemon.agentStorage.get(agent.id)).toBeNull();
    expect(await h.daemon.daemon.agentStorage.get(secondAgent.id)).toBeNull();
    console.info(
      JSON.stringify({
        codexProcessIds: pids,
        stopped: true,
        managedDirectoryRemoved: !existsSync(h.managed),
      }),
    );
  },
  90_000,
);
