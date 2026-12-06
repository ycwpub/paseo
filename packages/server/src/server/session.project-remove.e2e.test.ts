import { spawn } from "node:child_process";
import { once } from "node:events";
import { appendFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { withTimeout } from "../utils/promise-timeout.js";
import { readDaemonInstance } from "./daemon-files.js";
import {
  resolveManagedProjectPath,
  resolveManagedWorkspacePath,
} from "./project/project-storage-paths.js";
import { DaemonClient } from "./test-utils/daemon-client.js";

test("parent removal rejects before workspace or storage changes, then succeeds after child removal", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "project-remove-daemon-"));
  const home = path.join(root, "home");
  const paseoHome = path.join(home, ".paseo");
  const external = path.join(root, "external-code");
  const evidenceDir = process.env.PASEO_PROJECT_REMOVE_EVIDENCE_DIR;
  const records: unknown[] = [];
  const record = (entry: unknown) => records.push(entry);
  const snapshot = async (name: string, filePath: string) => {
    const content = await readFile(filePath, "utf8");
    record({ kind: "physical", name, filePath, content });
    return content;
  };
  await mkdir(home, { recursive: true });
  await mkdir(external);
  await writeFile(path.join(external, "sentinel.txt"), "external code stays\n");
  const supervisor = spawn(
    process.execPath,
    [
      "--conditions=source",
      "--import",
      "tsx",
      path.resolve(import.meta.dirname, "../../scripts/supervisor-entrypoint.ts"),
      "--dev",
      "--no-relay",
      "--no-mcp",
      "--no-inject-mcp",
      "--no-web-ui",
    ],
    {
      cwd: path.resolve(import.meta.dirname, "../.."),
      env: {
        PATH: process.env.PATH,
        LANG: process.env.LANG,
        HOME: home,
        USERPROFILE: home,
        CODEX_HOME: path.join(home, ".codex"),
        PASEO_HOME: paseoHome,
        PASEO_LISTEN: `127.0.0.1:${process.env.PASEO_PROJECT_REMOVE_TEST_PORT ?? "0"}`,
        PASEO_NODE_INSPECT: "0",
        PASEO_LOCAL_SPEECH_AUTO_DOWNLOAD: "0",
        CI: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = once(supervisor, "exit");
  let output = "";
  supervisor.stdout.on("data", (chunk) => {
    output += String(chunk);
  });
  supervisor.stderr.on("data", (chunk) => {
    output += String(chunk);
  });
  let client: DaemonClient | undefined;
  const projects: string[] = [];
  try {
    await expect
      .poll(() => readDaemonInstance(paseoHome), { timeout: 30_000 })
      .toMatchObject({ pid: supervisor.pid, listen: expect.stringMatching(/^127\.0\.0\.1:/) });
    const instance = await readDaemonInstance(paseoHome);
    if (!instance?.listen) throw new Error("Supervisor did not publish its listen address");
    record({ kind: "daemon", instance, home, paseoHome });
    client = new DaemonClient({
      url: `ws://${instance.listen}/ws`,
      appVersion: "0.19.2",
    });
    client.subscribeRawMessages((message) => record({ kind: "rpc-response", message }));
    await client.connect();
    await client.fetchAgents({ subscribe: {} });

    const addedParent = await client.createDirectorylessProject({ name: "Deletion parent" });
    expect(addedParent.error).toBeNull();
    if (!addedParent.project) throw new Error("Parent project missing");
    const parentId = addedParent.project.projectId;
    projects.push(parentId);
    const addedChild = await client.createDirectorylessProject({
      name: "Deletion child",
      parentProjectId: parentId,
    });
    expect(addedChild.error).toBeNull();
    if (!addedChild.project) throw new Error("Child project missing");
    const childId = addedChild.project.projectId;
    projects.unshift(childId);
    const created = await client.createWorkspace({
      source: { kind: "directory", path: external, projectId: parentId },
      title: "Parent workspace",
    });
    expect(created.error).toBeNull();
    if (!created.workspace) throw new Error("Parent workspace missing");
    const workspaceId = created.workspace.id;
    const projectFile = path.join(resolveManagedProjectPath(paseoHome, parentId), "owned.txt");
    const workspaceFile = path.join(
      resolveManagedWorkspacePath(paseoHome, parentId, workspaceId),
      "owned.txt",
    );
    await mkdir(path.dirname(workspaceFile), { recursive: true });
    await writeFile(projectFile, "parent project stays\n");
    await writeFile(workspaceFile, "parent workspace stays\n");
    const projectsPath = path.join(paseoHome, "projects/projects.json");
    const workspacesPath = path.join(paseoHome, "projects/workspaces.json");
    const beforeProjects = await snapshot("projects-before-rejection", projectsPath);
    const beforeWorkspaces = await snapshot("workspaces-before-rejection", workspacesPath);
    const beforeFetch = await client.fetchWorkspaces({ filter: { projectId: parentId } });

    record({ kind: "rpc-request", type: "project.remove.request", projectId: parentId });
    await expect(client.removeProject(parentId, "parent-reject")).rejects.toThrow(
      "Cannot remove a project with child projects. Remove its child projects first.",
    );
    expect(await snapshot("workspaces-after-rejection", workspacesPath)).toBe(beforeWorkspaces);
    expect(await snapshot("projects-after-rejection", projectsPath)).toBe(beforeProjects);
    const afterFetch = await client.fetchWorkspaces({ filter: { projectId: parentId } });
    expect(afterFetch.entries).toEqual(beforeFetch.entries);
    expect(afterFetch.entries.map((workspace) => workspace.id)).toEqual([workspaceId]);
    expect(await snapshot("parent-storage-after-rejection", projectFile)).toBe(
      "parent project stays\n",
    );
    expect(await snapshot("workspace-storage-after-rejection", workspaceFile)).toBe(
      "parent workspace stays\n",
    );
    expect(await snapshot("external-after-rejection", path.join(external, "sentinel.txt"))).toBe(
      "external code stays\n",
    );

    record({ kind: "rpc-request", type: "project.remove.request", projectId: childId });
    expect(await client.removeProject(childId, "child-remove")).toEqual({
      removedWorkspaceIds: [],
    });
    expect(JSON.parse(await snapshot("projects-after-child-removal", projectsPath))).toEqual(
      JSON.parse(beforeProjects).filter(
        (project: { projectId: string }) => project.projectId !== childId,
      ),
    );
    record({ kind: "rpc-request", type: "project.remove.request", projectId: parentId });
    expect(await client.removeProject(parentId, "parent-remove")).toEqual({
      removedWorkspaceIds: [workspaceId],
    });
    expect(JSON.parse(await snapshot("projects-after-parent-removal", projectsPath))).toEqual([]);
    expect((await client.fetchWorkspaces()).entries).toEqual([]);
    await expect(readFile(projectFile)).rejects.toMatchObject({ code: "ENOENT" });
    await expect(readFile(workspaceFile)).rejects.toMatchObject({ code: "ENOENT" });
    expect(
      await snapshot("external-after-parent-removal", path.join(external, "sentinel.txt")),
    ).toBe("external code stays\n");
    record({ kind: "result", status: "PASS", parentId, childId, workspaceId });
  } finally {
    try {
      if (client) {
        for (const projectId of projects) await client.removeProject(projectId);
        await client.close();
      }
    } finally {
      supervisor.kill("SIGTERM");
      const [exitCode, signal] = await withTimeout(exited, 20_000, "Supervisor did not exit");
      record({ kind: "cleanup", supervisorPid: supervisor.pid, exitCode, signal });
      await rm(root, { recursive: true, force: true });
      if (evidenceDir) {
        await mkdir(evidenceDir, { recursive: true });
        await appendFile(
          path.join(evidenceDir, "rpc-physical.ndjson"),
          records.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
        );
        await writeFile(path.join(evidenceDir, "supervisor.log"), output);
      }
      expect({ exitCode, signal }).toEqual({ exitCode: 0, signal: null });
    }
  }
}, 90_000);
