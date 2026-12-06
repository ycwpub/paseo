import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DaemonInstanceError } from "@getpaseo/server/daemon-control";
import type {
  DaemonInstance,
  startDaemonInstance,
  stopDaemonInstance,
} from "@getpaseo/server/daemon-control";

import { DEFAULT_DESKTOP_SETTINGS } from "../settings/desktop-settings";
import { createDaemonCommandHandlers, isDesktopManagedDaemonRunningSync } from "./daemon-manager";

const originalExecPath = process.execPath;
const originalResourcesPath = process.resourcesPath;

const mocks = vi.hoisted(() => ({
  paseoHome: "/tmp/paseo-desktop-daemon-manager-capability-test-home",
  settings: {
    releaseChannel: "stable",
    daemon: {
      manageBuiltInDaemon: true,
      keepRunningAfterQuit: true,
    },
  },
  runExternalCliJsonCommand: vi.fn(),
  runExternalCliTextCommand: vi.fn(),
  createNodeEntrypointInvocation: vi.fn(() => ({
    command: "node",
    args: [],
    env: {},
  })),
  instance: null as DaemonInstance | null,
  readDaemonInstance: vi.fn(),
  startDaemonInstance: vi.fn<typeof startDaemonInstance>(),
  stopDaemonInstance: vi.fn<typeof stopDaemonInstance>(),
  logInfo: vi.fn(),
  logError: vi.fn(),
  appLogPath: "/tmp/paseo-desktop-daemon-manager-capability-test-main.log",
  getElectronLogFile: vi.fn(),
}));

vi.mock("electron", () => ({
  app: {
    getPath: vi.fn(() => "/tmp/paseo-user-data"),
    getVersion: vi.fn(() => "1.2.3"),
    isPackaged: true,
  },
  ipcMain: { handle: vi.fn() },
  powerMonitor: { getSystemIdleTime: vi.fn(() => 0) },
}));

vi.mock("electron-log/main", () => ({
  default: {
    info: mocks.logInfo,
    error: mocks.logError,
    transports: {
      file: {
        getFile: mocks.getElectronLogFile,
      },
    },
  },
}));

vi.mock("@getpaseo/server/daemon-control", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  resolvePaseoHome: vi.fn(() => mocks.paseoHome),
  readDaemonInstance: mocks.readDaemonInstance,
  startDaemonInstance: mocks.startDaemonInstance,
  stopDaemonInstance: mocks.stopDaemonInstance,
}));

vi.mock("../settings/desktop-settings-electron.js", () => ({
  getDesktopSettingsStore: () => ({
    get: async () => mocks.settings,
    patch: vi.fn(),
    migrateLegacyRendererSettings: vi.fn(),
  }),
}));

vi.mock("./runtime-paths.js", () => ({
  createNodeEntrypointInvocation: mocks.createNodeEntrypointInvocation,
  resolveDaemonRunnerEntrypoint: vi.fn(() => ({
    entryPath: "/tmp/daemon.js",
    execArgv: [],
  })),
}));

vi.mock("./cli/external.js", () => ({
  runExternalCliJsonCommand: mocks.runExternalCliJsonCommand,
  runExternalCliTextCommand: mocks.runExternalCliTextCommand,
}));

function setProcessRuntime(input: { execPath: string; resourcesPath: string }): void {
  Object.defineProperty(process, "execPath", {
    configurable: true,
    value: input.execPath,
  });
  Object.defineProperty(process, "resourcesPath", {
    configurable: true,
    value: input.resourcesPath,
  });
}

function writeDesktopBuildMarker(desktopBuildId: string): void {
  mkdirSync(mocks.paseoHome, { recursive: true });
  writeFileSync(`${mocks.paseoHome}/desktop-daemon-build-id`, `${desktopBuildId}\n`);
}

function runningStatus(input: {
  serverId?: string;
  pid?: number;
  desktopManaged?: boolean;
  localDaemon?: "running" | "unresponsive";
  startedAt?: string;
}) {
  return {
    localDaemon: input.localDaemon ?? "running",
    connectedDaemon: input.localDaemon === "unresponsive" ? "unreachable" : "reachable",
    serverId: input.serverId ?? "server-1",
    pid: input.pid ?? 7675,
    listen: "127.0.0.1:6767",
    hostname: "dev-host",
    daemonVersion: input.localDaemon === "unresponsive" ? null : "1.2.3",
    desktopManaged: input.desktopManaged ?? true,
    startedAt: input.startedAt ?? mocks.instance?.startedAt ?? null,
  };
}

function mockRestartedDaemon(): void {
  mocks.runExternalCliJsonCommand
    .mockResolvedValueOnce({ action: "stopped" })
    .mockResolvedValueOnce(
      runningStatus({
        serverId: "server-2",
        pid: 8888,
        desktopManaged: true,
        startedAt: "2026-12-05T00:00:01.000Z",
      }),
    );
  mocks.startDaemonInstance.mockImplementation(async (input) => {
    const instance: DaemonInstance = {
      pid: 8888,
      startedAt: "2026-12-05T00:00:01.000Z",
      hostname: "dev-host",
      uid: 501,
      listen: "127.0.0.1:6767",
      desktopManaged: true,
    };
    mocks.instance = instance;
    input.onAcquired?.(instance);
    return { instance, spawned: true };
  });
}

describe("daemon-manager capability regressions", () => {
  beforeEach(() => {
    mocks.paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-daemon-capability-"));
    mocks.settings = DEFAULT_DESKTOP_SETTINGS;
    mocks.runExternalCliJsonCommand.mockReset();
    mocks.runExternalCliTextCommand.mockReset();
    mocks.createNodeEntrypointInvocation.mockReset();
    mocks.createNodeEntrypointInvocation.mockReturnValue({ command: "node", args: [], env: {} });
    mocks.instance = {
      pid: 7675,
      startedAt: "2026-12-05T00:00:00.000Z",
      hostname: "dev-host",
      uid: 501,
      listen: "127.0.0.1:6767",
      desktopManaged: true,
    };
    mocks.readDaemonInstance.mockReset();
    mocks.readDaemonInstance.mockImplementation(async () => mocks.instance);
    mocks.startDaemonInstance.mockReset();
    mocks.stopDaemonInstance.mockReset();
    mocks.stopDaemonInstance.mockImplementation(async (_home, options) => {
      const instance = mocks.instance!;
      if (options?.keepTerminals && instance.listen) {
        await options.requestShutdown?.({ ...instance, listen: instance.listen });
      }
      mocks.instance = null;
      return { action: "stopped", pid: instance.pid, forced: false, usedLifecycleRpc: true };
    });
    mocks.logInfo.mockReset();
    mocks.logError.mockReset();
    mocks.getElectronLogFile.mockReset();
    mocks.getElectronLogFile.mockReturnValue({ path: mocks.appLogPath });
    rmSync(mocks.appLogPath, { force: true });
  });

  afterEach(() => {
    rmSync(mocks.paseoHome, { recursive: true, force: true });
    rmSync(mocks.appLogPath, { force: true });
    Object.defineProperty(process, "execPath", {
      configurable: true,
      value: originalExecPath,
    });
    Object.defineProperty(process, "resourcesPath", {
      configurable: true,
      value: originalResourcesPath,
    });
  });

  it("returns pairing offers from the running daemon", async () => {
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(runningStatus({})).mockResolvedValueOnce({
      relayEnabled: true,
      url: "http://10.71.95.148:6769/#offer=all",
      qr: null,
      offers: [
        {
          endpoint: "10.71.95.148:6769",
          useTls: false,
          pairingBaseUrl: "http://10.71.95.148:6769",
          url: "http://10.71.95.148:6769/#offer=relay",
          qr: null,
        },
      ],
    });

    await expect(createDaemonCommandHandlers().desktop_daemon_pairing()).resolves.toMatchObject({
      relayEnabled: true,
      offers: [
        {
          endpoint: "10.71.95.148:6769",
          useTls: false,
          pairingBaseUrl: "http://10.71.95.148:6769",
        },
      ],
    });
    expect(mocks.runExternalCliJsonCommand).toHaveBeenLastCalledWith([
      "daemon",
      "pair",
      "--home",
      mocks.paseoHome,
      "--json",
    ]);
  });

  it("reports pairing command failures instead of claiming Relay is disabled", async () => {
    mocks.runExternalCliJsonCommand
      .mockResolvedValueOnce(runningStatus({}))
      .mockRejectedValueOnce(new Error("Invalid Relay HTTP connection address"));

    await expect(createDaemonCommandHandlers().desktop_daemon_pairing()).rejects.toThrow(
      "Invalid Relay HTTP connection address",
    );
  });

  it("restarts a desktop-managed daemon when a regular packaged build id differs", async () => {
    setProcessRuntime({
      execPath: "/tmp/Paseo.app/Contents/MacOS/Paseo",
      resourcesPath: "/tmp/Paseo.app/Contents/Resources",
    });
    writeDesktopBuildMarker("1.2.3|/Applications/Old-Paseo.app/Contents/MacOS/Paseo");
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(runningStatus({}));
    mockRestartedDaemon();

    await expect(createDaemonCommandHandlers().start_desktop_daemon()).resolves.toMatchObject({
      serverId: "server-2",
      status: "running",
    });
    expect(mocks.startDaemonInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "node",
        args: [],
        desktopManaged: true,
        mode: "managed",
      }),
    );
    expect(readFileSync(path.join(mocks.paseoHome, "desktop-daemon-build-id"), "utf8")).toBe(
      "1.2.3|/tmp/Paseo.app/Contents/MacOS/Paseo|/tmp/Paseo.app/Contents/Resources\n",
    );
  });

  it("lets a packaged Linux daemon discover the installed network helper", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
    Object.defineProperty(process, "platform", { ...platform, value: "linux" });
    setProcessRuntime({
      execPath: "/opt/Paseo/Paseo",
      resourcesPath: "/opt/Paseo/resources",
    });
    writeDesktopBuildMarker("1.2.3|/tmp/Old-Paseo");
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(runningStatus({}));
    mockRestartedDaemon();

    try {
      await expect(createDaemonCommandHandlers().start_desktop_daemon()).resolves.toMatchObject({
        status: "running",
        pid: 8888,
      });
      const [options] = mocks.startDaemonInstance.mock.calls[0]!;
      expect(options.env).not.toHaveProperty("PASEO_LINUX_NETWORK_HELPER_PATH");
    } finally {
      Object.defineProperty(process, "platform", platform);
    }
  });

  it("does not replace a running test-build daemon from a regular desktop app", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo.app/Contents/MacOS/Paseo",
      resourcesPath: "/Applications/Paseo.app/Contents/Resources",
    });
    writeDesktopBuildMarker(
      "1.2.3|/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
    );
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(runningStatus({}));

    await expect(createDaemonCommandHandlers().start_desktop_daemon()).resolves.toMatchObject({
      serverId: "server-1",
      status: "running",
    });
    expect(mocks.startDaemonInstance).not.toHaveBeenCalled();
  });

  it("does not stop a test-build daemon when a regular desktop app quits", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo.app/Contents/MacOS/Paseo",
      resourcesPath: "/Applications/Paseo.app/Contents/Resources",
    });
    writeDesktopBuildMarker(
      "1.2.3|/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
    );
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(runningStatus({}));

    await expect(
      createDaemonCommandHandlers().stop_desktop_daemon({ reason: "quit" }),
    ).resolves.toMatchObject({
      serverId: "server-1",
      status: "running",
    });
    expect(mocks.runExternalCliJsonCommand).toHaveBeenCalledTimes(1);
  });

  it("does not replace an unmarked daemon for regular packaged builds", async () => {
    setProcessRuntime({
      execPath: "/tmp/Paseo.app/Contents/MacOS/Paseo",
      resourcesPath: "/tmp/Paseo.app/Contents/Resources",
    });
    mocks.runExternalCliJsonCommand.mockResolvedValue(runningStatus({ desktopManaged: false }));

    await expect(createDaemonCommandHandlers().start_desktop_daemon()).resolves.toMatchObject({
      serverId: "server-1",
      status: "running",
    });
    expect(mocks.runExternalCliJsonCommand).toHaveBeenCalledTimes(1);
    expect(mocks.startDaemonInstance).not.toHaveBeenCalled();
  });

  it("restarts an unmarked daemon for test builds when the build id is missing", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
      resourcesPath: "/Applications/Paseo-Feishu-Test.app/Contents/Resources",
    });
    mocks.instance!.desktopManaged = false;
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(runningStatus({ desktopManaged: false }));
    mockRestartedDaemon();

    await expect(createDaemonCommandHandlers().start_desktop_daemon()).resolves.toMatchObject({
      serverId: "server-2",
      status: "running",
    });
    expect(mocks.startDaemonInstance).toHaveBeenCalledWith(
      expect.objectContaining({
        command: "node",
        args: [],
        desktopManaged: true,
        mode: "managed",
      }),
    );
  });

  it("leaves an unowned unmarked daemon running when the test app updates", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
      resourcesPath: "/Applications/Paseo-Feishu-Test.app/Contents/Resources",
    });
    mocks.instance!.desktopManaged = false;
    mocks.runExternalCliJsonCommand.mockResolvedValue(runningStatus({ desktopManaged: false }));

    await expect(
      createDaemonCommandHandlers().stop_desktop_daemon({ reason: "app_update" }),
    ).resolves.toMatchObject({ status: "running", pid: 7675 });
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
    expect(mocks.runExternalCliJsonCommand).toHaveBeenCalledTimes(1);
  });

  it("still replaces a desktop-marked daemon during a test app update", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
      resourcesPath: "/Applications/Paseo-Feishu-Test.app/Contents/Resources",
    });
    mocks.runExternalCliJsonCommand.mockResolvedValue({ action: "shutdown_requested" });

    await expect(
      createDaemonCommandHandlers().stop_desktop_daemon({ reason: "app_update" }),
    ).resolves.toMatchObject({ status: "stopped" });
    expect(mocks.stopDaemonInstance).toHaveBeenCalledWith(
      mocks.paseoHome,
      expect.objectContaining({ instance: expect.objectContaining({ pid: 7675 }) }),
    );
  });

  it("respects built-in daemon management being off during automatic replacement", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
      resourcesPath: "/Applications/Paseo-Feishu-Test.app/Contents/Resources",
    });
    mocks.settings = {
      ...DEFAULT_DESKTOP_SETTINGS,
      daemon: { ...DEFAULT_DESKTOP_SETTINGS.daemon, manageBuiltInDaemon: false },
    };
    mocks.runExternalCliJsonCommand.mockResolvedValue(runningStatus({}));

    await expect(
      createDaemonCommandHandlers().stop_desktop_daemon({ reason: "app_update" }),
    ).resolves.toMatchObject({ status: "running" });
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
  });

  it("stops the captured unmarked unresponsive daemon for test builds before starting", async () => {
    setProcessRuntime({
      execPath: "/Applications/Paseo-Feishu-Test.app/Contents/MacOS/Paseo-Feishu-Test",
      resourcesPath: "/Applications/Paseo-Feishu-Test.app/Contents/Resources",
    });
    mocks.instance!.desktopManaged = false;
    mocks.runExternalCliJsonCommand.mockResolvedValueOnce(
      runningStatus({
        desktopManaged: false,
        localDaemon: "unresponsive",
      }),
    );
    mockRestartedDaemon();

    await expect(createDaemonCommandHandlers().start_desktop_daemon()).resolves.toMatchObject({
      serverId: "server-2",
      status: "running",
    });
    expect(mocks.createNodeEntrypointInvocation).toHaveBeenCalledWith(
      expect.objectContaining({ args: [] }),
    );
    expect(mocks.stopDaemonInstance).toHaveBeenCalledWith(
      mocks.paseoHome,
      expect.objectContaining({
        instance: expect.objectContaining({ pid: 7675 }),
        keepTerminals: process.platform !== "win32",
      }),
    );
  });

  it("does not claim or automatically stop a daemon launched by another desktop session", async () => {
    mocks.runExternalCliJsonCommand.mockResolvedValue(runningStatus({}));
    const handlers = createDaemonCommandHandlers();

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      ownedByDesktop: false,
    });
    await expect(handlers.stop_desktop_daemon({ reason: "quit" })).resolves.toMatchObject({
      status: "running",
    });
    expect(mocks.startDaemonInstance).not.toHaveBeenCalled();
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
    expect(isDesktopManagedDaemonRunningSync()).toBe(false);
  });

  it("rejects stale stop confirmation when the same PID has a different start time", async () => {
    const handlers = createDaemonCommandHandlers();
    const confirmed = { pid: mocks.instance!.pid, startedAt: "2025-01-01T00:00:00.000Z" };

    await expect(handlers.stop_desktop_daemon(confirmed)).rejects.toThrow(
      "Daemon changed since confirmation",
    );
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();

    await expect(
      handlers.stop_desktop_daemon({
        pid: mocks.instance!.pid,
        startedAt: mocks.instance!.startedAt,
      }),
    ).resolves.toMatchObject({ status: "stopped" });
    expect(mocks.stopDaemonInstance).toHaveBeenCalledWith(
      mocks.paseoHome,
      expect.objectContaining({ instance: expect.objectContaining({ pid: confirmed.pid }) }),
    );
  });

  it("retains ownership of a not-ready launch and rejects a replaced PID lock", async () => {
    mocks.instance = null;
    mocks.startDaemonInstance.mockImplementation(async (input) => {
      const instance: DaemonInstance = {
        pid: process.pid,
        startedAt: "2026-12-05T00:00:02.000Z",
        hostname: "dev-host",
        uid: 501,
        desktopManaged: true,
      };
      mocks.instance = instance;
      input.onAcquired?.(instance);
      throw new DaemonInstanceError("DAEMON_NOT_READY", "Not ready");
    });
    mocks.runExternalCliJsonCommand.mockImplementation(async () => ({
      ...runningStatus({ pid: process.pid }),
      localDaemon: "not_ready",
      connectedDaemon: "unreachable",
      listen: null,
    }));
    const handlers = createDaemonCommandHandlers();

    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "starting",
      pid: process.pid,
      ownedByDesktop: true,
    });
    const instance = mocks.instance!;
    const lockPath = path.join(mocks.paseoHome, "paseo.pid");
    writeFileSync(lockPath, JSON.stringify(instance));
    expect(isDesktopManagedDaemonRunningSync()).toBe(true);
    writeFileSync(lockPath, JSON.stringify({ ...instance, startedAt: "replacement" }));
    expect(isDesktopManagedDaemonRunningSync()).toBe(false);
    writeFileSync(lockPath, JSON.stringify(instance));

    await expect(handlers.stop_desktop_daemon({ reason: "quit" })).resolves.toMatchObject({
      status: "stopped",
    });
    expect(mocks.stopDaemonInstance).toHaveBeenCalledWith(
      mocks.paseoHome,
      expect.objectContaining({ instance, keepTerminals: false }),
    );
  });

  it("does not stamp its build ID onto a supervisor replaced during startup", async () => {
    mocks.instance = null;
    mocks.startDaemonInstance.mockImplementation(async (input) => {
      const acquired: DaemonInstance = {
        pid: 8888,
        startedAt: "2026-12-05T00:00:02.000Z",
        hostname: "dev-host",
        uid: 501,
        listen: "127.0.0.1:6799",
        desktopManaged: true,
      };
      input.onAcquired?.(acquired);
      mocks.instance = { ...acquired, startedAt: "2026-12-05T00:00:03.000Z" };
      return { instance: mocks.instance, spawned: false };
    });
    mocks.runExternalCliJsonCommand.mockImplementation(async () => runningStatus({ pid: 8888 }));

    const handlers = createDaemonCommandHandlers();
    await expect(handlers.start_desktop_daemon()).resolves.toMatchObject({
      status: "running",
      ownedByDesktop: false,
    });
    expect(existsSync(path.join(mocks.paseoHome, "desktop-daemon-build-id"))).toBe(false);
    await expect(handlers.stop_desktop_daemon({ reason: "quit" })).resolves.toMatchObject({
      status: "running",
    });
    expect(mocks.stopDaemonInstance).not.toHaveBeenCalled();
  });

  it("checks the live lock before stamping even when the CLI status predates replacement", async () => {
    mocks.instance = null;
    mocks.startDaemonInstance.mockImplementation(async (input) => {
      const acquired: DaemonInstance = {
        pid: 8888,
        startedAt: "2026-12-05T00:00:02.000Z",
        hostname: "dev-host",
        uid: 501,
        listen: "127.0.0.1:6799",
        desktopManaged: true,
      };
      mocks.instance = acquired;
      input.onAcquired?.(acquired);
      return { instance: acquired, spawned: true };
    });
    mocks.runExternalCliJsonCommand.mockImplementation(async () => {
      const status = runningStatus({ pid: 8888 });
      mocks.instance = { ...mocks.instance!, startedAt: "2026-12-05T00:00:03.000Z" };
      return status;
    });

    await createDaemonCommandHandlers().start_desktop_daemon();
    expect(existsSync(path.join(mocks.paseoHome, "desktop-daemon-build-id"))).toBe(false);
  });
});
