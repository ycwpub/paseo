import { existsSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import pino from "pino";
import {
  WorkspaceFilesSession,
  type WorkspaceFilesSessionHost,
} from "./workspace-files-session.js";
import {
  createWorkspaceFilesSessionLogger,
  extendWorkspaceFilesSessionHost,
} from "./workspace-files-session-extensions.js";
import { DownloadTokenStore } from "../../file-download/token-store.js";
import { DAEMON_STATE_ACCESS_MESSAGE, DaemonStateGuard } from "../../daemon-state-guard.js";
import type { SessionOutboundMessage } from "../../messages.js";
const tempDirs: string[] = [];
afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});
function makeDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}
function makeSubsystem(
  options: {
    hasBinaryChannel?: boolean;
    emitBinary?: (frame: Uint8Array) => Promise<void> | void;
  } = {},
) {
  const emitted: SessionOutboundMessage[] = [];
  const binary: Uint8Array[] = [];
  let hasBinary = options.hasBinaryChannel ?? false;
  const host: WorkspaceFilesSessionHost = {
    emit: (msg) => emitted.push(msg),
    emitBinary: async (frame) => {
      binary.push(frame);
      await options.emitBinary?.(frame);
    },
    hasBinaryChannel: () => hasBinary,
  };
  const paseoHome = makeDir("workspace-files-home-");
  const subsystem = new WorkspaceFilesSession({
    host: extendWorkspaceFilesSessionHost(host),
    downloadTokenStore: new DownloadTokenStore({ ttlMs: 60000 }),
    paseoHome,
    daemonState: new DaemonStateGuard({ paseoHome }),
    logger: createWorkspaceFilesSessionLogger(pino({ level: "silent" })),
  });
  return {
    subsystem,
    emitted,
    binary,
    paseoHome,
    setHasBinary: (value: boolean) => {
      hasBinary = value;
    },
  };
}
describe("WorkspaceFilesSession", () => {
  test("marks a missing directory with a domain error code and preserves the filesystem error", async () => {
    const cwd = makeDir("workspace-files-missing-");
    const { subsystem, emitted } = makeSubsystem();
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "missing",
      mode: "list",
      requestId: "req-missing",
    });
    expect(emitted).toHaveLength(1);
    const message = emitted[0];
    if (message.type !== "file_explorer_response") {
      throw new Error(`expected file_explorer_response, got ${message.type}`);
    }
    expect(message.payload.error).toContain("ENOENT");
    expect(message.payload).toEqual({
      cwd,
      path: "missing",
      mode: "list",
      directory: null,
      file: null,
      error: expect.stringContaining("ENOENT"),
      errorCode: "not_found",
      requestId: "req-missing",
    });
    expect(existsSync(join(cwd, "missing"))).toBe(false);
  });

  test("marks a path below a file as missing and preserves ENOTDIR", async () => {
    const cwd = makeDir("workspace-files-notdir-");
    writeFileSync(join(cwd, "notes.txt"), "existing");
    const { subsystem, emitted } = makeSubsystem();
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt/child",
      mode: "list",
      requestId: "req-notdir",
    });
    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: {
          cwd,
          path: "notes.txt/child",
          mode: "list",
          directory: null,
          file: null,
          error: expect.stringContaining("ENOTDIR"),
          errorCode: "not_found",
          requestId: "req-notdir",
        },
      },
    ]);
  });

  test("preserves the error when an existing file is requested as a directory", async () => {
    const cwd = makeDir("workspace-files-list-file-");
    writeFileSync(join(cwd, "notes.txt"), "existing");
    const { subsystem, emitted } = makeSubsystem();
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "notes.txt",
      mode: "list",
      requestId: "req-list-file",
    });
    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: {
          cwd,
          path: "notes.txt",
          mode: "list",
          directory: null,
          file: null,
          error: "Requested path is not a directory",
          requestId: "req-list-file",
        },
      },
    ]);
  });

  test("preserves outside-workspace refusal without classifying it as missing", async () => {
    const cwd = makeDir("workspace-files-outside-");
    const { subsystem, emitted } = makeSubsystem();
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd,
      path: "../",
      mode: "list",
      requestId: "req-outside",
    });
    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: {
          cwd,
          path: "../",
          mode: "list",
          directory: null,
          file: null,
          error: "Access outside of workspace is not allowed",
          requestId: "req-outside",
        },
      },
    ]);
  });

  test("preserves daemon-state refusal even when the protected path is missing", async () => {
    const { subsystem, emitted, paseoHome } = makeSubsystem();
    await subsystem.handleFileExplorerRequest({
      type: "file_explorer_request",
      cwd: paseoHome,
      path: "local-credential",
      mode: "file",
      requestId: "req-daemon",
    });
    expect(emitted).toEqual([
      {
        type: "file_explorer_response",
        payload: {
          cwd: paseoHome,
          path: "local-credential",
          mode: "file",
          directory: null,
          file: null,
          error: DAEMON_STATE_ACCESS_MESSAGE,
          requestId: "req-daemon",
        },
      },
    ]);
  });
});
