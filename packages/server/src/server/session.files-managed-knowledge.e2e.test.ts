import { spawn } from "node:child_process";
import { once } from "node:events";
import {
  appendFile,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { withTimeout } from "../utils/promise-timeout.js";
import { readDaemonInstance } from "./daemon-files.js";
import { ensureManagedProjectStorageRoot } from "./project/project-storage-paths.js";
import { DaemonClient } from "./test-utils/daemon-client.js";

test("new managed Project knowledge roots support Explorer create and save without opening missing or outside paths", async () => {
  const evidenceDir = process.env.PASEO_EXPLORER_ROOTS_EVIDENCE_DIR;
  if (evidenceDir) await mkdir(evidenceDir, { recursive: true });
  const root = await mkdtemp(path.join(evidenceDir ?? os.tmpdir(), "knowledge-roots-"));
  const home = path.join(root, "home");
  const paseoHome = path.join(home, ".paseo");
  const records: unknown[] = [];
  const record = (entry: unknown) => records.push(entry);
  await mkdir(home);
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
        PASEO_LISTEN: "127.0.0.1:0",
        PASEO_NODE_INSPECT: "0",
        PASEO_LOCAL_SPEECH_AUTO_DOWNLOAD: "0",
        CI: "true",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  const exited = once(supervisor, "exit");
  let output = "";
  supervisor.stdout.on("data", (chunk) => (output += String(chunk)));
  supervisor.stderr.on("data", (chunk) => (output += String(chunk)));
  let client: DaemonClient | undefined;
  try {
    await expect
      .poll(() => readDaemonInstance(paseoHome), { timeout: 30_000 })
      .toMatchObject({
        pid: supervisor.pid,
        listen: expect.stringMatching(/^127\.0\.0\.1:/),
      });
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
    const added = await client.createDirectorylessProject({
      name: "Empty knowledge roots #69",
    });
    expect(added.error).toBeNull();
    if (!added.project) throw new Error("Project missing");
    const projectRoot = added.project.projectRootPath;
    record({ kind: "project", project: added.project });

    const missing = path.join(root, "unconfigured-knowledge");
    record({
      kind: "rpc-request",
      type: "file_explorer_request",
      cwd: missing,
      path: ".",
    });
    await expect(client.listDirectory(missing, ".")).rejects.toThrow("ENOENT");
    await expect(lstat(missing)).rejects.toMatchObject({ code: "ENOENT" });
    const missingNested = path.join(projectRoot, "knowledge", "unconfigured");
    await expect(client.listDirectory(missingNested, ".")).rejects.toThrow("ENOENT");
    await expect(lstat(missingNested)).rejects.toMatchObject({
      code: "ENOENT",
    });
    await expect(client.listDirectory(projectRoot, "../")).rejects.toThrow(
      "Access outside of workspace is not allowed",
    );
    await expect(client.readFile(paseoHome, "local-credential")).rejects.toThrow(
      "Access to Paseo daemon state is not allowed",
    );

    for (const name of ["knowledge", ".agents", ".agent", ".claude", ".codex", ".trae"]) {
      const cwd = path.join(projectRoot, name);
      record({
        kind: "rpc-request",
        type: "file_explorer_request",
        cwd,
        path: ".",
        mode: "list",
      });
      const listed = await client.listDirectory(cwd, ".").catch((error: Error) => {
        record({ kind: "root-failure", cwd, error: error.message });
        expect.soft(error.message, `${name} must be an empty usable knowledge root`).toBeNull();
        return null;
      });
      if (!listed) continue;
      expect(listed).toEqual({ path: ".", entries: [] });
      expect((await lstat(cwd)).isDirectory()).toBe(true);
      expect((await lstat(cwd)).isSymbolicLink()).toBe(false);
      const created = await client.createFileEntry({
        cwd,
        parentPath: ".",
        name: "matrix-knowledge.txt",
        kind: "file",
      });
      expect(created).toMatchObject({
        success: true,
        path: "matrix-knowledge.txt",
        error: null,
      });
      const initial = await client.readFile(cwd, "matrix-knowledge.txt");
      const content = `Managed ${name} knowledge #69\n`;
      expect(
        await client.writeFile({
          cwd,
          path: "matrix-knowledge.txt",
          content,
          expectedModifiedAt: initial.modifiedAt,
          expectedRevision: initial.revision,
        }),
      ).toMatchObject({ status: "written" });
      const filePath = path.join(cwd, "matrix-knowledge.txt");
      const physical = await readFile(filePath, "utf8");
      record({ kind: "physical", filePath, content: physical });
      expect(physical).toBe(content);
      expect(
        Buffer.from((await client.readFile(cwd, "matrix-knowledge.txt")).bytes).toString(),
      ).toBe(content);
      await expect(client.listDirectory(cwd, "../")).rejects.toThrow(
        "Access outside of workspace is not allowed",
      );
      await expect(
        client.createFileEntry({
          cwd,
          parentPath: "../",
          name: "escape.txt",
          kind: "file",
        }),
      ).resolves.toMatchObject({
        success: false,
        error: "Access outside of workspace is not allowed",
      });
      await expect(lstat(path.join(projectRoot, "escape.txt"))).rejects.toMatchObject({
        code: "ENOENT",
      });
    }

    await rm(path.join(projectRoot, "knowledge"), {
      recursive: true,
      force: true,
    });
    await symlink(home, path.join(projectRoot, "knowledge"), "dir");
    await rm(path.join(projectRoot, ".agents"), {
      recursive: true,
      force: true,
    });
    await writeFile(path.join(projectRoot, ".agents"), "existing file stays");
    await ensureManagedProjectStorageRoot(paseoHome, added.project.projectId);
    expect((await lstat(path.join(projectRoot, "knowledge"))).isSymbolicLink()).toBe(true);
    expect(await readFile(path.join(projectRoot, ".agents"), "utf8")).toBe("existing file stays");
    await expect(lstat(path.join(home, "knowledge"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    record({
      kind: "boundary",
      existingKnowledgeSymlinkPreserved: true,
      existingFilePreserved: true,
    });

    const second = await client.createDirectorylessProject({
      name: "Redirect boundary #69",
    });
    expect(second.error).toBeNull();
    if (!second.project) throw new Error("Second Project missing");
    const secondRoot = second.project.projectRootPath;
    await rm(path.join(secondRoot, "knowledge"), {
      recursive: true,
      force: true,
    });
    await rm(projectRoot, { recursive: true, force: true });
    await symlink(secondRoot, projectRoot, "dir");
    await ensureManagedProjectStorageRoot(paseoHome, added.project.projectId);
    await expect(lstat(path.join(secondRoot, "knowledge"))).rejects.toMatchObject({
      code: "ENOENT",
    });
    record({
      kind: "boundary",
      redirectedProjectRootNotInitialized: true,
      projectRoot,
      secondRoot,
    });
  } finally {
    try {
      await client?.close();
    } finally {
      supervisor.kill("SIGTERM");
      const [exitCode, signal] = await withTimeout(exited, 20_000, "Supervisor did not exit");
      record({
        kind: "cleanup",
        supervisorPid: supervisor.pid,
        exitCode,
        signal,
      });
      if (evidenceDir) {
        await appendFile(
          path.join(evidenceDir, "rpc-physical.ndjson"),
          records.map((entry) => JSON.stringify(entry)).join("\n") + "\n",
        );
        await writeFile(path.join(evidenceDir, "supervisor.log"), output);
      }
      await rm(root, { recursive: true, force: true });
      expect({ exitCode, signal }).toEqual({ exitCode: 0, signal: null });
    }
  }
}, 90_000);
