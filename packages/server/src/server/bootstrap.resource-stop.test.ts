import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fork } from "node:child_process";
import { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import pino from "pino";
import { expect, test, vi } from "vitest";

import { createPaseoDaemon } from "./bootstrap.js";
import { ScheduleService } from "./schedule/service.js";
import { ClientAccessStore } from "./client-access-store.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestAgentClients } from "./test-utils/fake-agent-client.js";
import * as terminalFactory from "../terminal/terminal-manager-factory.js";
import { createWorkerTerminalManager } from "../terminal/worker-terminal-manager.js";

vi.mock("./speech/providers/local/runtime.js", () => ({
  initializeLocalSpeechServices: async () => ({
    turnDetectionService: null,
    sttService: null,
    ttsService: null,
    dictationSttService: null,
    localVoiceTtsProvider: null,
    localModelConfig: null,
    availability: { configured: false, modelsDir: null },
    cleanup: async () => {},
  }),
}));

function deferred() {
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function boundary(event: string, data: Record<string, unknown>) {
  console.log(JSON.stringify({ event, pid: process.pid, ...data }));
}

test.each(["ACK", "close"] as const)(
  "native shutdown formal daemon joins terminal %s gate and freezes before idle await",
  async (stage) => {
    const directory = mkdtempSync(join(tmpdir(), "b14-terminal-gate-"));
    const ackGate = join(directory, "ack");
    const exitGate = join(directory, "exit");
    const script = join(directory, "worker.cjs");
    writeFileSync(
      script,
      `
      const fs = require("node:fs");
      let request;
      process.on("message", (message) => {
        if (message.type === "shutdown" || message.type === "killAll") request = message;
      });
      const timer = setInterval(() => {
        if (!request || !fs.existsSync(${JSON.stringify(ackGate)})) return;
        process.send?.({type:"response", requestId:request.requestId, ok:true});
        request = null;
        const exit = setInterval(() => {
          if (!fs.existsSync(${JSON.stringify(exitGate)})) return;
          clearInterval(timer); clearInterval(exit);
          if (process.connected) process.disconnect();
        }, 5);
      }, 5);
    `,
    );
    const child = fork(script, [], { execArgv: [], stdio: ["ignore", "pipe", "pipe", "ipc"] });
    const exited = new Promise<void>((resolve) =>
      child.once("exit", (code, signal) => {
        boundary("terminal-fixture-child-exit", {
          childPid: child.pid,
          code,
          signal,
          stdoutEnded: child.stdout!.readableEnded,
          stderrEnded: child.stderr!.readableEnded,
        });
        resolve();
      }),
    );
    child.stdout!.resume();
    child.stderr!.resume();
    const closed = new Promise<void>((resolve) => child.once("close", () => resolve()));
    const owner = createWorkerTerminalManager({ forkWorker: () => child });
    const factory = vi
      .spyOn(terminalFactory, "createConfiguredTerminalManager")
      .mockReturnValue(owner);
    let f: Awaited<ReturnType<typeof fixture>> | undefined;
    let stopping: Promise<void> | undefined;
    let settled = false;
    const idleGate = deferred();
    const schedule = vi
      .spyOn(ScheduleService.prototype, "listActiveAgentTargetIds")
      .mockImplementation(async () => {
        await idleGate.promise;
        return new Set<string>();
      });
    try {
      f = await fixture();
      f.idle.callback();
      await vi.waitFor(() => expect(schedule).toHaveBeenCalledOnce());
      if (stage === "close") writeFileSync(ackGate, "release");
      stopping = f.daemon.stop();
      void stopping.then(() => {
        settled = true;
        return settled;
      });
      if ("shutdown" in f.daemon.terminalManager) {
        await expect(
          f.daemon.terminalManager.createTerminal({ cwd: directory, workspaceId: "late" }),
        ).rejects.toThrow(/shut/i);
      }
      idleGate.resolve();
      await new Promise((resolve) => setTimeout(resolve, 100));
      process.kill(child.pid!, 0);
      boundary("terminal-daemon-product-gate", {
        stage,
        settled,
        childPid: child.pid,
        childState: "LIVE",
        ...f.snapshot(),
      });
      expect(settled).toBe(false);
      expect(f.daemon.stop()).toBe(stopping);
      writeFileSync(ackGate, "release");
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(settled).toBe(false);
      writeFileSync(exitGate, "release");
      await stopping;
      await closed;
      expect(() => process.kill(child.pid!, 0)).toThrow(expect.objectContaining({ code: "ESRCH" }));
      boundary("terminal-daemon-product-stop", {
        stage,
        settled,
        childPid: child.pid,
        childState: "ESRCH",
        ...f.snapshot(),
      });
    } finally {
      idleGate.resolve();
      writeFileSync(ackGate, "release");
      writeFileSync(exitGate, "release");
      const killed =
        child.exitCode === null && child.signalCode === null ? child.kill("SIGKILL") : false;
      boundary("terminal-fixture-cleanup-start", {
        childPid: child.pid,
        killed,
        exitCode: child.exitCode,
        signalCode: child.signalCode,
      });
      await exited;
      child.stdout!.destroy();
      child.stderr!.destroy();
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          boundary("terminal-fixture-close-guard-failure", {
            childPid: child.pid,
            closesGot: Reflect.get(child, "_closesGot"),
            closesNeeded: Reflect.get(child, "_closesNeeded"),
            channel: Boolean(child.channel),
            connected: child.connected,
            stdio: child.stdio.map((stream) => stream && { destroyed: stream.destroyed }),
          });
          reject(new Error("Fixture child close was not observed"));
        }, 500);
        void closed.then(() => {
          clearTimeout(timer);
          resolve();
          return undefined;
        });
      });
      boundary("terminal-daemon-fixture-child-close", { stage, childPid: child.pid });
      await f?.teardown(stopping);
      factory.mockRestore();
      schedule.mockRestore();
      rmSync(directory, { recursive: true, force: true });
    }
  },
);

async function fixture() {
  const directory = mkdtempSync(join(tmpdir(), "b14-resource-stop-"));
  const paseoHome = join(directory, ".paseo");
  const staticDir = join(directory, "static");
  mkdirSync(paseoHome);
  mkdirSync(staticDir);
  const intervals: {
    ms: number | undefined;
    timer: ReturnType<typeof setInterval>;
    callback: () => void;
    stack: string | undefined;
  }[] = [];
  const set = global.setInterval;
  const intervalObserver = vi.spyOn(global, "setInterval").mockImplementation((fn, ms, ...args) => {
    const timer = set(fn, ms, ...args);
    intervals.push({ ms, timer, callback: () => fn(...args), stack: new Error().stack });
    return timer;
  });
  const servers = new Set<Server>();
  const listen = Server.prototype.listen;
  const listenObserver = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
    this: Server,
    ...args: unknown[]
  ) {
    if (args[1] === "0.0.0.0") args[1] = "127.0.0.1";
    servers.add(this);
    return Reflect.apply(listen, this, args);
  });
  const logger = pino({ level: "silent" });
  const daemon = await createPaseoDaemon(
    {
      listen: "127.0.0.1:0",
      paseoHome,
      staticDir,
      corsAllowedOrigins: [],
      hostnames: true,
      mcpEnabled: false,
      mcpDebug: false,
      agentClients: createTestAgentClients(),
      agentStoragePath: join(paseoHome, "agents"),
      relayEnabled: false,
      pluginsEnabled: false,
      appBaseUrl: "http://127.0.0.1",
      speech: {
        providers: {
          dictationStt: { provider: "local", enabled: false, explicit: true },
          voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
          voiceStt: { provider: "local", enabled: false, explicit: true },
          voiceTts: { provider: "local", enabled: false, explicit: true },
        },
        sttLanguages: { dictation: "en", voice: "en" },
      },
    },
    logger,
  );
  await daemon.start();
  const idle = intervals.find((x) => x.ms === 15000 && x.stack?.includes("bootstrap.ts"));
  const history = intervals.find(
    (x) => x.ms === 3600000 && x.stack?.includes("client-access-store.ts"),
  );
  if (!idle || !history) throw new Error("Missing real owner intervals");
  const snapshot = () => ({
    fixtureDirectory: { path: directory, exists: existsSync(directory) },
    timers: [idle, history].map((x) => ({
      id: Number(x.timer),
      ms: x.ms,
      destroyed: (x.timer as unknown as { _destroyed: boolean })._destroyed,
      hasRef: x.timer.hasRef(),
    })),
    listeners: [...servers].map((server) => ({
      listening: server.listening,
      address: server.address(),
    })),
  });
  return {
    daemon,
    idle,
    history,
    paseoHome,
    servers,
    snapshot,
    async teardown(stopping?: Promise<void>) {
      await (stopping ?? daemon.stop());
      boundary("resource-before-fixture-teardown", snapshot());
      // RED cleanup is deliberately separate from product stop assertions.
      for (const x of intervals) clearInterval(x.timer);
      boundary("resource-after-fixture-teardown", snapshot());
      intervalObserver.mockRestore();
      listenObserver.mockRestore();
      rmSync(directory, { recursive: true, force: true });
      boundary("resource-fixture-directory-removed", snapshot());
    },
  };
}

test("formal daemon stop destroys both real timers and rejects retained scheduled work", async () => {
  const f = await fixture();
  const schedule = vi.spyOn(ScheduleService.prototype, "listActiveAgentTargetIds");
  const collect = vi.spyOn(f.daemon.agentManager, "collectIdleAgents");
  const start = vi.spyOn(ClientAccessStore.prototype, "startConnection");
  const target = f.daemon.getListenTarget();
  if (!target || target.type !== "tcp") throw new Error("Missing TCP listener");
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${target.port}/ws`,
    clientId: "retained-history",
    clientType: "cli",
    reconnect: { enabled: false },
  });
  let stopping: Promise<void> | undefined;
  let clock: ReturnType<typeof vi.spyOn> | undefined;
  try {
    await client.connect();
    await client.getUsageBudget();
    expect(start).toHaveBeenCalledOnce();
    stopping = f.daemon.stop();
    const synchronous = f.snapshot();
    await stopping;
    f.idle.callback();
    await nextTurn();
    clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86400000);
    const file = join(f.paseoHome, "client-access.json");
    const before = readFileSync(file);
    expect(JSON.parse(before.toString()).history).toHaveLength(1);
    f.history.callback();
    const after = readFileSync(file);
    boundary("resource-product-stop", {
      synchronous,
      ...f.snapshot(),
      physicalHistory: {
        path: file,
        beforeBase64: before.toString("base64"),
        afterBase64: after.toString("base64"),
      },
      callbackMode: "actual retained callbacks, explicit invocation; Date.now +31d, not wall-clock",
    });
    expect(synchronous.timers[0].destroyed).toBe(true);
    expect(f.snapshot().timers.every((x) => x.destroyed)).toBe(true);
    expect(schedule).not.toHaveBeenCalled();
    expect(collect).not.toHaveBeenCalled();
    expect(after).toEqual(before);
    expect([...f.servers].every((s) => !s.listening)).toBe(true);
  } finally {
    clock?.mockRestore();
    start.mockRestore();
    await client.close();
    await f.teardown(stopping);
    schedule.mockRestore();
    collect.mockRestore();
  }
});

test.each(["protected IDs", "collector"] as const)(
  "stop joins an admitted %s gate before closing dependencies or agents",
  async (stage) => {
    const f = await fixture();
    const gate = deferred();
    const protectedIds = ScheduleService.prototype.listActiveAgentTargetIds;
    const schedule = vi
      .spyOn(ScheduleService.prototype, "listActiveAgentTargetIds")
      .mockImplementation(async function () {
        if (stage === "protected IDs") await gate.promise;
        return protectedIds.call(this);
      });
    const originalCollect = f.daemon.agentManager.collectIdleAgents.bind(f.daemon.agentManager);
    const collect = vi
      .spyOn(f.daemon.agentManager, "collectIdleAgents")
      .mockImplementation(async (options) => {
        if (stage === "collector") await gate.promise;
        return originalCollect(options);
      });
    const closeAgents = vi.spyOn(f.daemon.agentManager, "prepareForShutdown");
    const stopSchedule = vi.spyOn(ScheduleService.prototype, "stop");
    let stopping: Promise<void> | undefined;
    let settled = false;
    try {
      f.idle.callback();
      await vi.waitFor(() => expect(schedule).toHaveBeenCalledOnce());
      if (stage === "collector") await vi.waitFor(() => expect(collect).toHaveBeenCalledOnce());
      expect(collect.mock.calls.length).toBe(stage === "collector" ? 1 : 0);
      stopping = f.daemon.stop();
      void stopping.then(() => {
        settled = true;
        return settled;
      });
      f.idle.callback();
      await new Promise((resolve) => setTimeout(resolve, 100));
      boundary("resource-admitted-gate-pending", {
        stage,
        settled,
        agentShutdown: closeAgents.mock.calls.length,
        scheduleShutdown: stopSchedule.mock.calls.length,
        ...f.snapshot(),
      });
      expect(settled).toBe(false);
      expect(closeAgents).not.toHaveBeenCalled();
      expect(stopSchedule).not.toHaveBeenCalled();
      expect([...f.servers].every((s) => s.listening)).toBe(true);
      gate.resolve();
      await stopping;
      f.idle.callback();
      await nextTurn();
      if (stage === "collector") await vi.waitFor(() => expect(collect).toHaveBeenCalledOnce());
      expect(schedule).toHaveBeenCalledOnce();
      expect(collect.mock.calls.length).toBe(stage === "collector" ? 1 : 0);
      expect(closeAgents).toHaveBeenCalledOnce();
      boundary("resource-admitted-gate-released", { stage, settled, ...f.snapshot() });
    } finally {
      gate.resolve();
      await f.teardown(stopping);
      schedule.mockRestore();
      collect.mockRestore();
      closeAgents.mockRestore();
      stopSchedule.mockRestore();
    }
  },
);

test.each(["protected IDs", "collector"] as const)(
  "stop joins a rejecting admitted %s sweep and continues shutdown",
  async (stage) => {
    const f = await fixture();
    const gate = deferred();
    const schedule = vi
      .spyOn(ScheduleService.prototype, "listActiveAgentTargetIds")
      .mockImplementation(async () => {
        if (stage === "protected IDs") await gate.promise;
        return new Set<string>();
      });
    const collect = vi
      .spyOn(f.daemon.agentManager, "collectIdleAgents")
      .mockImplementation(async () => {
        await gate.promise;
        return { collected: [], failures: [] };
      });
    const closeAgents = vi.spyOn(f.daemon.agentManager, "prepareForShutdown");
    let stopping: Promise<void> | undefined;
    try {
      f.idle.callback();
      await nextTurn();
      stopping = f.daemon.stop();
      await nextTurn();
      expect(closeAgents).not.toHaveBeenCalled();
      gate.reject(new Error("expected admitted sweep failure"));
      await stopping;
      f.idle.callback();
      await nextTurn();
      expect(schedule).toHaveBeenCalledOnce();
      expect(closeAgents).toHaveBeenCalledOnce();
      expect(f.snapshot().timers.every((x) => x.destroyed)).toBe(true);
      boundary("resource-rejected-sweep-joined", { stage, ...f.snapshot() });
    } finally {
      gate.resolve();
      await f.teardown(stopping);
      schedule.mockRestore();
      collect.mockRestore();
      closeAgents.mockRestore();
    }
  },
);

test("ordinary admitted sweeps stay single-flight and resume after settlement", async () => {
  const f = await fixture();
  const gate = deferred();
  const collected = deferred();
  const original = f.daemon.agentManager.collectIdleAgents.bind(f.daemon.agentManager);
  const collect = vi
    .spyOn(f.daemon.agentManager, "collectIdleAgents")
    .mockImplementation(async (options) => {
      await gate.promise;
      const result = await original(options);
      collected.resolve();
      return result;
    });
  const schedule = vi.spyOn(ScheduleService.prototype, "listActiveAgentTargetIds");
  try {
    f.idle.callback();
    await vi.waitFor(() => expect(collect).toHaveBeenCalledOnce());
    f.idle.callback();
    await nextTurn();
    expect(schedule).toHaveBeenCalledOnce();
    expect(collect).toHaveBeenCalledOnce();
    gate.resolve();
    await collected.promise;
    await nextTurn();
    f.idle.callback();
    await vi.waitFor(() => expect(collect).toHaveBeenCalledTimes(2));
    expect(schedule).toHaveBeenCalledTimes(2);
    expect(collect).toHaveBeenCalledTimes(2);
  } finally {
    gate.resolve();
    await f.teardown();
    schedule.mockRestore();
    collect.mockRestore();
  }
});
