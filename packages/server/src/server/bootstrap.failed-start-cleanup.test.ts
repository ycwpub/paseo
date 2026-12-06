import http from "node:http";
import os from "node:os";
import path from "node:path";
import { access, mkdtemp, rm } from "node:fs/promises";
import pino from "pino";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createPaseoDaemon, type PaseoDaemon } from "./bootstrap.js";
import { BuiltinPluginLoader } from "./plugins/builtin/index.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { createSpeechService } from "./speech/speech-runtime.js";
import { VoiceAssistantWebSocketServer } from "./websocket-server.js";
import { ScheduleService } from "./schedule/service.js";
import { WorkflowService } from "./workflow/service.js";
import { ProjectIndexService } from "./project/project-index-service.js";
import { DaemonConfigStore } from "./daemon-config-store.js";

const captured = vi.hoisted(() => ({
  idle: [] as Array<
    ReturnType<typeof import("./agent/idle-runtime-cleanup/index.js").createIdleRuntimeCleanup>
  >,
}));
vi.mock("./agent/idle-runtime-cleanup/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./agent/idle-runtime-cleanup/index.js")>();
  return {
    ...actual,
    createIdleRuntimeCleanup: (...args: Parameters<typeof actual.createIdleRuntimeCleanup>) => {
      const cleanup = actual.createIdleRuntimeCleanup(...args);
      vi.spyOn(cleanup, "close");
      captured.idle.push(cleanup);
      return cleanup;
    },
  };
});

let root: string;
let daemon: PaseoDaemon | undefined;
beforeEach(async () => {
  root = await mkdtemp(path.join(os.tmpdir(), "paseo-failed-start-"));
  captured.idle.length = 0;
});
afterEach(async () => {
  await daemon?.stop().catch(() => undefined);
  daemon = undefined;
  vi.restoreAllMocks();
  await rm(root, { recursive: true, force: true });
});

async function createFixture(options?: { listen?: string; start?: () => void }) {
  const logLines: string[] = [];
  const logger = pino({ level: "warn" }, { write: (line: string) => logLines.push(line) });
  const speech = createSpeechService({ logger });
  if (options?.start) vi.spyOn(speech, "start").mockImplementation(options.start);
  const speechStop = vi.spyOn(speech, "stop");
  const originalWsClose = VoiceAssistantWebSocketServer.prototype.close;
  const originalScheduleStop = ScheduleService.prototype.stop;
  const wsClose = vi.spyOn(VoiceAssistantWebSocketServer.prototype, "close");
  const wsBegin = vi.spyOn(VoiceAssistantWebSocketServer.prototype, "beginAcceptingConnections");
  const scheduleStop = vi.spyOn(ScheduleService.prototype, "stop");
  const workflowStop = vi.spyOn(WorkflowService.prototype, "stop");
  const indexStop = vi.spyOn(ProjectIndexService.prototype, "stop");
  const configListeners: Array<{ field: string; dispose: ReturnType<typeof vi.fn> }> = [];
  const onFieldChange = DaemonConfigStore.prototype.onFieldChange;
  vi.spyOn(DaemonConfigStore.prototype, "onFieldChange").mockImplementation(function (
    this: DaemonConfigStore,
    ...args: Parameters<typeof onFieldChange>
  ) {
    const dispose = vi.fn(onFieldChange.apply(this, args));
    configListeners.push({ field: args[0], dispose });
    return dispose;
  });
  const intervals = vi.spyOn(globalThis, "setInterval");
  const clearInterval = vi.spyOn(globalThis, "clearInterval");
  daemon = await createPaseoDaemon(
    {
      listen: options?.listen ?? "127.0.0.1:0",
      paseoHome: path.join(root, "home"),
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      staticDir: path.join(root, "static"),
      mcpDebug: false,
      agentClients: createTestAgentClients(),
      agentStoragePath: path.join(root, "home", "agents"),
      relayEnabled: false,
      appBaseUrl: "https://app.paseo.sh",
    },
    logger,
    {
      builtinPlugins: new BuiltinPluginLoader(undefined, []),
      lazyTerminalWorker: true,
      speechService: speech,
    },
  );
  return {
    daemon,
    logLines,
    speechStop,
    wsClose,
    wsBegin,
    scheduleStop,
    workflowStop,
    indexStop,
    configListeners,
    intervals,
    clearInterval,
    originalWsClose,
    originalScheduleStop,
  };
}

test("late failed start closes created sockets, idle clocks and started services", async () => {
  const failure = new Error("injected speech startup failure");
  const fixture = await createFixture({
    start: () => {
      throw failure;
    },
  });
  await expect(fixture.daemon.start()).rejects.toBe(failure);
  expect(fixture.wsBegin).toHaveBeenCalledTimes(1);
  expect(fixture.wsClose).toHaveBeenCalledTimes(1);
  expect(captured.idle[0]!.close).toHaveBeenCalledTimes(1);
  expect(fixture.scheduleStop).toHaveBeenCalledTimes(1);
  expect(fixture.workflowStop).toHaveBeenCalledTimes(1);
  expect(fixture.indexStop).toHaveBeenCalledTimes(1);
  expect(fixture.speechStop).toHaveBeenCalledTimes(1);
  for (const field of ["idleRuntimeCleanup", "relay"]) {
    const listener = fixture.configListeners.find((entry) => entry.field === field);
    expect(listener, field).toBeDefined();
    expect(listener!.dispose, field).toHaveBeenCalledTimes(1);
  }
  for (const result of fixture.intervals.mock.results) {
    if (result.type === "return") {
      expect(fixture.clearInterval).toHaveBeenCalledWith(result.value);
    }
  }
  await expect(access(path.join(root, "home", "local-credential"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  await expect(access(path.join(root, "home", "paseo.db-wal"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("cleanup failures do not mask startup failure or prevent later resource release", async () => {
  const failure = new Error("original startup failure");
  const fixture = await createFixture({
    start: () => {
      throw failure;
    },
  });
  fixture.wsClose.mockImplementation(async function (this: VoiceAssistantWebSocketServer) {
    await fixture.originalWsClose.call(this);
    throw new Error("injected websocket cleanup failure");
  });
  fixture.scheduleStop.mockImplementationOnce(async function (this: ScheduleService) {
    await fixture.originalScheduleStop.call(this);
    throw new Error("injected schedule cleanup failure");
  });
  await expect(fixture.daemon.start()).rejects.toBe(failure);
  expect(fixture.wsClose).toHaveBeenCalledTimes(1);
  expect(fixture.speechStop).toHaveBeenCalledTimes(1);
  expect(captured.idle[0]!.close).toHaveBeenCalledTimes(1);
  expect(fixture.logLines.join("\n")).toContain("Failed-start cleanup");
  expect(fixture.logLines.join("\n")).toContain("injected websocket cleanup failure");
  expect(fixture.logLines.join("\n")).toContain("injected schedule cleanup failure");
  await expect(access(path.join(root, "home", "paseo.db-wal"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("main listen failure closes assembled resources even without a websocket server", async () => {
  const occupied = http.createServer();
  await new Promise<void>((resolve) => occupied.listen(0, "127.0.0.1", resolve));
  const address = occupied.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  try {
    const fixture = await createFixture({ listen: `127.0.0.1:${address.port}` });
    await expect(fixture.daemon.start()).rejects.toMatchObject({ code: "EADDRINUSE" });
    expect(fixture.wsClose).not.toHaveBeenCalled();
    expect(captured.idle[0]!.close).toHaveBeenCalledTimes(1);
    expect(fixture.scheduleStop).toHaveBeenCalledTimes(1);
    expect(fixture.workflowStop).toHaveBeenCalledTimes(1);
  } finally {
    await new Promise<void>((resolve) => occupied.close(() => resolve()));
  }
});

test("normal start and stop still release the same websocket and idle owners", async () => {
  const fixture = await createFixture();
  await fixture.daemon.start();
  expect(fixture.wsClose).not.toHaveBeenCalled();
  await fixture.daemon.stop();
  daemon = undefined;
  expect(fixture.wsClose).toHaveBeenCalledTimes(1);
  expect(captured.idle[0]!.close).toHaveBeenCalledTimes(1);
  expect(fixture.scheduleStop).toHaveBeenCalledTimes(1);
  expect(fixture.workflowStop).toHaveBeenCalledTimes(1);
});
