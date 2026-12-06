import { expect, test, vi } from "vitest";
import pino from "pino";
import type { TerminalManager } from "../terminal/terminal-manager.js";
import { createPersistedWorkspaceRecord } from "./workspace-registry.js";
import { WorkspaceActivityOperations } from "./workspace-activity-operations.js";
import {
  createWorkspaceScriptRuntimeStore,
  createWorkspaceScriptsServiceWithActivity,
} from "./workspace-script-activity.js";

test("a service launch reserves the workspace before config and port planning awaits", async () => {
  const activity = new WorkspaceActivityOperations();
  const store = createWorkspaceScriptRuntimeStore(activity.run.bind(activity));
  let release!: () => void;
  let started!: () => void;
  const entered = new Promise<void>((resolve) => {
    started = resolve;
  });
  const planning = new Promise<void>((resolve) => {
    release = resolve;
  });
  const spawn = vi.fn(async () => ({ scriptName: "service", port: null, terminalId: "terminal" }));
  const service = createWorkspaceScriptsServiceWithActivity({
    scriptRuntimeStore: store,
    terminalManager: {} as TerminalManager,
    workspaceRegistry: {
      get: async () =>
        createPersistedWorkspaceRecord({
          workspaceId: "ws",
          projectId: "p",
          cwd: "/tmp/repo",
          kind: "directory",
          displayName: "Task",
          createdAt: "date",
          updatedAt: "date",
        }),
    },
    workspaceRuntimeStore: { get: () => undefined },
    getDaemonTcpHost: () => "127.0.0.1",
    resolveScriptHealth: null,
    getGlobalServicePorts: async () => {
      started();
      await planning;
      return undefined;
    },
    logger: pino({ level: "silent" }),
    emit: () => {},
    publishStatusUpdate: () => {},
    spawnWorkspaceScript: spawn,
    assertAutomationAllowed: async () => {},
  });
  const launch = service.start({ workspaceId: "ws", scriptName: "service", requestId: "start" });
  await entered;
  let archived = false;
  await activity.autoArchive(
    "ws",
    async () => {
      archived = true;
    },
    async () => {},
  );
  expect(archived).toBe(false);
  expect(spawn).not.toHaveBeenCalled();
  release();
  await launch;
  expect(spawn).toHaveBeenCalledOnce();
});
