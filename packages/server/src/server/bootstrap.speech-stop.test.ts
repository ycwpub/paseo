import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { closeSync, openSync, writeSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { Server } from "node:http";
import os from "node:os";
import path from "node:path";
import { Writable } from "node:stream";
import pino from "pino";
import { BUILTIN_PROVIDER_IDS } from "@getpaseo/protocol/provider-manifest";
import { expect, it, vi } from "vitest";

import { createPaseoDaemon } from "./bootstrap.js";
import type { InitializedLocalSpeech } from "./speech/providers/local/runtime.js";
import type { TextToSpeechProvider } from "./speech/speech-provider.js";
import { createTestAgentClient, createTestAgentClients } from "./test-utils/fake-agent-client.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { VoiceAssistantWebSocketServer } from "./websocket-server.js";
import { Session } from "./session.js";
import { VoiceSession } from "./session/voice/voice-session.js";
import type { VoiceTurnController } from "./session/voice/voice-turn-controller.js";
import {
  LocalSpeechWorkerClient,
  WorkerBackedSpeechToTextProvider,
  WorkerBackedTextToSpeechProvider,
  WorkerBackedTurnDetectionProvider,
} from "./speech/providers/local/worker-client.js";
import type { LocalSpeechWorkerRequest } from "./speech/providers/local/worker-protocol.js";

const factory = vi.hoisted(() => ({
  initialize: vi.fn<() => Promise<InitializedLocalSpeech>>(),
}));

vi.mock("./speech/providers/local/runtime.js", () => ({
  initializeLocalSpeechServices: factory.initialize,
}));

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function within<T>(promise: Promise<T>): Promise<T> {
  let guard!: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        guard = setTimeout(() => reject(new Error("Speech stop test gate timed out")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(guard);
  }
}

async function settlesBeforeRelease(stopping: Promise<void>): Promise<boolean> {
  let guard!: ReturnType<typeof setTimeout>;
  try {
    return await Promise.race([
      stopping.then(() => true),
      new Promise<boolean>((resolve) => {
        guard = setTimeout(() => resolve(false), 100);
      }),
    ]);
  } finally {
    clearTimeout(guard);
  }
}

async function assertDaemonSpeechStop(lateInitialization: boolean): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "b14-daemon-speech-stop-"));
  const paseoHome = path.join(root, ".paseo");
  const staticDir = path.join(root, "static");
  const initialized = deferred();
  const cleanupEntered = deferred();
  const cleanupReleased = deferred();
  const cleanupFinished = deferred();
  const ready = deferred();
  let cleanupComplete = false;
  const provider: TextToSpeechProvider & { id: string } = {
    id: "caller-test-local-tts",
    synthesizeSpeech: async () => {
      throw new Error("This caller test must not synthesize speech");
    },
  };
  const readProvider = vi.fn(() => provider);
  const cleanup = vi.fn(async () => {
    cleanupEntered.resolve();
    await cleanupReleased.promise;
    cleanupComplete = true;
    cleanupFinished.resolve();
  });
  factory.initialize.mockReset();
  factory.initialize.mockImplementation(async () => {
    await initialized.promise;
    return {
      turnDetectionService: null,
      sttService: null,
      get ttsService() {
        return readProvider();
      },
      dictationSttService: null,
      localVoiceTtsProvider: provider,
      localModelConfig: null,
      availability: { configured: false, modelsDir: null },
      cleanup,
    };
  });

  const logSink = new Writable({
    write(chunk, _encoding, done) {
      for (const line of chunk.toString().trim().split("\n")) {
        const entry = JSON.parse(line);
        if (entry.msg === "Speech provider reconciliation completed") ready.resolve();
      }
      process.stdout.write(chunk);
      done();
    },
  });
  const logger = pino({ level: "info" }, logSink);
  let daemon: Awaited<ReturnType<typeof createPaseoDaemon>> | undefined;
  let stopping: Promise<void> | undefined;
  let port = 0;
  let httpCloseEntered = false;
  const listen = Server.prototype.listen;
  // Bootstrap also opens a LAN listener; keep its real socket inside this loopback fixture.
  const listenObserver = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
    this: Server,
    ...args: unknown[]
  ) {
    if (args[1] === "0.0.0.0") args[1] = "127.0.0.1";
    return Reflect.apply(listen, this, args);
  });
  const close = Server.prototype.close;
  const closeObserver = vi.spyOn(Server.prototype, "close").mockImplementation(function (
    this: Server,
    ...args
  ) {
    const address = this.address();
    if (address && typeof address !== "string" && address.port === port) {
      httpCloseEntered = true;
    }
    return Reflect.apply(close, this, args);
  });
  try {
    await mkdir(paseoHome, { recursive: true });
    await mkdir(staticDir);
    daemon = await createPaseoDaemon(
      {
        listen: "127.0.0.1:0",
        paseoHome,
        staticDir,
        corsAllowedOrigins: [],
        hostnames: true,
        mcpEnabled: false,
        mcpDebug: false,
        agentClients: createTestAgentClients(),
        agentStoragePath: path.join(paseoHome, "agents"),
        relayEnabled: false,
        pluginsEnabled: false,
        appBaseUrl: "http://127.0.0.1",
        speech: {
          providers: {
            dictationStt: { provider: "local", enabled: false, explicit: true },
            voiceTurnDetection: { provider: "local", enabled: false, explicit: true },
            voiceStt: { provider: "local", enabled: false, explicit: true },
            voiceTts: { provider: "local", enabled: true, explicit: true },
          },
          sttLanguages: { dictation: "en", voice: "en" },
        },
      },
      logger,
    );
    await within(daemon.start());
    const target = daemon.getListenTarget();
    if (!target || target.type !== "tcp") throw new Error("Missing test TCP listener");
    port = target.port;
    expect(port).toBeGreaterThan(0);
    expect(factory.initialize).toHaveBeenCalledOnce();

    if (!lateInitialization) {
      initialized.resolve();
      await within(ready.promise);
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(readProvider).toHaveBeenCalledOnce();
    }
    stopping = daemon.stop();
    let settledBeforeInit = false;
    if (lateInitialization) {
      settledBeforeInit = await settlesBeforeRelease(stopping);
      logger.info(
        { event: "daemon-stop-before-init-release", settledBeforeInit, httpCloseEntered, port },
        "Caller stop boundary",
      );
      initialized.resolve();
    }
    await within(cleanupEntered.promise);
    const settledBeforeCleanup = await settlesBeforeRelease(stopping);
    logger.info(
      {
        event: "daemon-stop-before-cleanup-release",
        lateInitialization,
        settledBeforeInit,
        settledBeforeCleanup,
        httpCloseEntered,
        cleanupComplete,
        cleanupCalls: cleanup.mock.calls.length,
        providerReads: readProvider.mock.calls.length,
        port,
      },
      "Caller stop boundary",
    );
    expect(cleanup).toHaveBeenCalledOnce();
    expect(cleanupComplete).toBe(false);
    expect(settledBeforeInit, "daemon stop returned before late initialization").toBe(false);
    expect(settledBeforeCleanup, "daemon stop returned before provider cleanup").toBe(false);
    expect(httpCloseEntered, "HTTP close started before speech cleanup completed").toBe(false);
    if (lateInitialization) {
      expect(readProvider, "late provider must not be installed after stop").not.toHaveBeenCalled();
    }
    cleanupReleased.resolve();
    await within(stopping);
    expect(cleanupComplete).toBe(true);
    expect(httpCloseEntered).toBe(true);
    expect(cleanup).toHaveBeenCalledOnce();
    if (lateInitialization) expect(readProvider).not.toHaveBeenCalled();
    logger.info(
      { event: "daemon-stop-complete-before-fixture-teardown", cleanupComplete, httpCloseEntered },
      "Caller stop boundary",
    );
  } finally {
    initialized.resolve();
    cleanupReleased.resolve();
    try {
      if (daemon) {
        stopping ??= daemon.stop();
        await within(stopping);
        await within(cleanupFinished.promise);
      }
    } finally {
      closeObserver.mockRestore();
      listenObserver.mockRestore();
      logSink.end();
      await rm(root, { recursive: true, force: true });
    }
  }
}

it("joins ready speech cleanup before daemon stop returns or HTTP closes", async () => {
  await assertDaemonSpeechStop(false);
});

it("joins late speech initialization and cleanup without installing the late provider", async () => {
  await assertDaemonSpeechStop(true);
});

it("finishes real active voice, WS session and HTTP cleanup after the local speech owner stops", async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), "b14-q1-active-voice-"));
  const paseoHome = path.join(root, ".paseo");
  const staticDir = path.join(root, "static");
  const ready = deferred();
  const logSink = new Writable({
    write(chunk, _encoding, done) {
      for (const line of chunk.toString().trim().split("\n")) {
        if (JSON.parse(line).msg === "Speech provider reconciliation completed") ready.resolve();
      }
      process.stdout.write(chunk);
      done();
    },
  });
  const logger = pino({ level: "info" }, logSink);
  const workers: ChildProcess[] = [];
  const requests: LocalSpeechWorkerRequest[] = [];
  const childCloses: Promise<void>[] = [];
  let workerClosed = false;
  let workerPaused = false;
  const owner = new LocalSpeechWorkerClient({
    logger,
    config: {
      modelsDir: "/never-load-models",
      voiceSttModel: "parakeet-tdt-0.6b-v2-int8",
      dictationSttModel: "parakeet-tdt-0.6b-v2-int8",
      voiceTtsModel: "kokoro-en-v0_19",
    },
    forkWorker: () => {
      const stdout = openSync(path.join(root, `worker-${workers.length}.stdout`), "wx", 0o600);
      const stderr = openSync(path.join(root, `worker-${workers.length}.stderr`), "wx", 0o600);
      const child = spawn(
        process.execPath,
        [
          "-e",
          `
        process.on("message", message => {
          process.send({
            type: "response", requestId: message.requestId, ok: true,
            result: message.type === "session.create" ? { requiredSampleRate: 16000 } : undefined,
          });
        });
      `,
        ],
        { stdio: ["ignore", "pipe", "pipe", "ipc"] },
      );
      child.stdout!.on("data", (chunk: Buffer) => writeSync(stdout, chunk));
      child.stderr!.on("data", (chunk: Buffer) => writeSync(stderr, chunk));
      child.on("exit", (code, signal) =>
        logger.info(
          { event: "q1-worker-exit", workerPid: child.pid, code, signal },
          "Active voice boundary",
        ),
      );
      childCloses.push(
        new Promise<void>((resolve) =>
          child.once("close", (code, signal) => {
            closeSync(stdout);
            closeSync(stderr);
            workerClosed = true;
            logger.info(
              {
                event: "q1-worker-close",
                workerPid: child.pid,
                code,
                signal,
                stdoutEnded: child.stdout!.readableEnded,
                stderrEnded: child.stderr!.readableEnded,
              },
              "Active voice boundary",
            );
            resolve();
          }),
        ),
      );
      workers.push(child);
      const send = child.send.bind(child);
      return {
        get connected() {
          return child.connected;
        },
        get killed() {
          return child.killed;
        },
        get pid() {
          return child.pid;
        },
        stderr: child.stderr,
        send(message, callback) {
          requests.push(message);
          return send(message, (error) => callback(error ?? null));
        },
        disconnect() {
          child.disconnect();
        },
        kill(signal) {
          return child.kill(signal);
        },
        on(event, listener) {
          child.on(event, listener);
          return this;
        },
      };
    },
  });
  const stt = new WorkerBackedSpeechToTextProvider(owner, "voiceStt");
  const vad = new WorkerBackedTurnDetectionProvider(owner);
  const tts = new WorkerBackedTextToSpeechProvider(owner);
  let speechCleanupComplete = false;
  factory.initialize.mockReset();
  factory.initialize.mockResolvedValue({
    sttService: stt,
    turnDetectionService: vad,
    dictationSttService: new WorkerBackedSpeechToTextProvider(owner, "dictationStt"),
    ttsService: tts,
    localVoiceTtsProvider: tts,
    localModelConfig: null,
    availability: { configured: true, modelsDir: "/never-load-models" },
    cleanup: async () => {
      await owner.shutdown();
      speechCleanupComplete = true;
      logger.info({ event: "q1-speech-owner-stop", workerClosed }, "Active voice boundary");
    },
  });
  let wsServer: VoiceAssistantWebSocketServer | undefined;
  const acceptingServers: VoiceAssistantWebSocketServer[] = [];
  const accepting = VoiceAssistantWebSocketServer.prototype.beginAcceptingConnections;
  const acceptingObserver = vi
    .spyOn(VoiceAssistantWebSocketServer.prototype, "beginAcceptingConnections")
    .mockImplementation(function (this: VoiceAssistantWebSocketServer) {
      acceptingServers.push(this);
      accepting.call(this);
    });
  const servers = new Set<Server>();
  const closedServers = new Set<Server>();
  const listen = Server.prototype.listen;
  const listenObserver = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
    this: Server,
    ...args: unknown[]
  ) {
    if (args[1] === "0.0.0.0") args[1] = "127.0.0.1";
    servers.add(this);
    this.once("close", () => closedServers.add(this));
    return Reflect.apply(listen, this, args);
  });
  let daemon: Awaited<ReturnType<typeof createPaseoDaemon>> | undefined;
  let client: DaemonClient | undefined;
  let stopping: Promise<void> | undefined;
  let productComplete = false;
  const agentClients = Object.fromEntries(
    BUILTIN_PROVIDER_IDS.map((provider) => [provider, createTestAgentClient(provider)]),
  );
  try {
    await mkdir(paseoHome);
    await mkdir(staticDir);
    daemon = await createPaseoDaemon(
      {
        listen: "127.0.0.1:0",
        paseoHome,
        staticDir,
        corsAllowedOrigins: [],
        hostnames: true,
        mcpEnabled: false,
        mcpDebug: false,
        agentClients,
        agentStoragePath: path.join(paseoHome, "agents"),
        relayEnabled: false,
        pluginsEnabled: false,
        appBaseUrl: "http://127.0.0.1",
        speech: {
          providers: {
            dictationStt: { provider: "local", enabled: true, explicit: true },
            voiceTurnDetection: { provider: "local", enabled: true, explicit: true },
            voiceStt: { provider: "local", enabled: true, explicit: true },
            voiceTts: { provider: "local", enabled: true, explicit: true },
          },
          sttLanguages: { dictation: "en", voice: "en" },
        },
      },
      logger,
    );
    await within(daemon.start());
    await within(ready.promise);
    wsServer = acceptingServers[0];
    const target = daemon.getListenTarget();
    if (!target || target.type !== "tcp") throw new Error("Missing loopback HTTP listener");
    const http = [...servers].find((server) => {
      const address = server.address();
      return address && typeof address !== "string" && address.port === target.port;
    })!;
    expect(http.listening).toBe(true);
    client = new DaemonClient({ url: `ws://127.0.0.1:${target.port}/ws` });
    await within(client.connect());
    const agent = await within(client.createAgent({ config: { provider: "codex", cwd: root } }));
    const enabled = await within(client.setVoiceMode(true, agent.id));
    expect(enabled).toMatchObject({ accepted: true, enabled: true, error: null });
    expect(factory.initialize).toHaveBeenCalledOnce();
    expect(workers).toHaveLength(1);
    expect(requests.filter((r) => r.type === "session.create").map((r) => r.kind)).toEqual([
      "voiceStt",
      "vad",
    ]);
    const connections = Reflect.get(wsServer!, "sessions") as Map<object, { session: Session }>;
    expect(connections.size).toBe(1);
    const [socket, connection] = [...connections][0];
    expect(connection.session).toBeInstanceOf(Session);
    const voice = Reflect.get(connection.session, "voiceSession") as VoiceSession;
    expect(voice).toBeInstanceOf(VoiceSession);
    expect(Reflect.get(voice, "isVoiceMode")).toBe(true);
    const controller = Reflect.get(voice, "voiceTurnController") as VoiceTurnController;
    expect(controller).not.toBeNull();
    const emitters = [
      ...(Reflect.get(owner, "sessionEmitters") as Map<string, EventEmitter>).values(),
    ];
    expect(emitters).toHaveLength(2);
    for (const emitter of emitters)
      expect(Reflect.get(emitter, "connectedSessionId")).not.toBeNull();
    const input = {
      audioBase64: Buffer.alloc(480, 1).toString("base64"),
      format: "pcm;rate=24000",
    };
    await within(controller.appendClientChunk(input));
    await new Promise<void>((resolve) => setImmediate(resolve));
    const beforeStop = requests.length;
    logger.info(
      {
        event: "q1-active-voice-before-stop",
        sessions: connections.size,
        creates: 2,
        beforeStop,
        workerPid: workers[0].pid,
      },
      "Active voice boundary",
    );
    process.kill(workers[0].pid!, "SIGSTOP");
    workerPaused = true;
    stopping = daemon.stop();
    const settledWithChildPaused = await settlesBeforeRelease(stopping);
    expect(settledWithChildPaused, "daemon stop must wait for the actual paused child close").toBe(
      false,
    );
    expect(Reflect.get(owner, "stopped")).toBe(true);
    expect(workerClosed).toBe(false);
    expect(speechCleanupComplete).toBe(false);
    expect(http.listening).toBe(true);
    expect(Reflect.get(socket, "readyState")).toBe(1);
    expect(requests).toHaveLength(beforeStop);
    logger.info(
      {
        event: "q1-actual-child-close-paused",
        workerPid: workers[0].pid,
        settledWithChildPaused,
        workerClosed,
        speechCleanupComplete,
        httpListening: http.listening,
      },
      "Active voice boundary",
    );
    process.kill(workers[0].pid!, "SIGCONT");
    workerPaused = false;
    await within(stopping);
    expect(speechCleanupComplete).toBe(true);
    expect(workerClosed).toBe(true);
    expect(() => process.kill(workers[0].pid!, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
    expect(Reflect.get(connection.session, "isCleanedUp")).toBe(true);
    expect(Reflect.get(voice, "abortController").signal.aborted).toBe(true);
    expect(Reflect.get(voice, "voiceTurnController")).toBeNull();
    expect(Reflect.get(voice, "isVoiceMode")).toBe(false);
    expect(Reflect.get(voice, "voiceModeAgentId")).toBeNull();
    for (const emitter of emitters) expect(Reflect.get(emitter, "connectedSessionId")).toBeNull();
    await within(controller.appendClientChunk(input));
    expect(requests).toHaveLength(beforeStop);
    expect(workers).toHaveLength(1);
    expect(connections.size).toBe(0);
    expect(Reflect.get(socket, "readyState")).toBe(3);
    expect(Reflect.get(wsServer!, "pendingConnectionCleanups").size).toBe(0);
    expect(http.listening).toBe(false);
    expect(closedServers.has(http)).toBe(true);
    productComplete = true;
    logger.info(
      {
        event: "q1-active-voice-product-stop-before-teardown",
        speechCleanupComplete,
        workerClosed,
        workerPid: workers[0].pid,
        workerPhysical: "ESRCH",
        controllerClosed: true,
        voiceClosed: true,
        sessions: connections.size,
        wsClosed: true,
        httpClosed: true,
        newIpc: requests.length - beforeStop,
        forks: workers.length,
      },
      "Active voice boundary",
    );
  } finally {
    logger.info(
      { event: "q1-active-voice-fixture-teardown", productComplete },
      "Active voice boundary",
    );
    client?.close();
    if (workerPaused) {
      process.kill(workers[0].pid!, "SIGCONT");
      workerPaused = false;
    }
    await owner.shutdown();
    await Promise.all(childCloses);
    if (daemon) await (stopping ?? daemon.stop()).catch(() => undefined);
    // Only failed RED/setup runs need fixture-owned socket cleanup; never counts as product success.
    if (!productComplete) {
      await wsServer?.close().catch(() => undefined);
      await Promise.all(
        [...servers].map(
          (server) =>
            new Promise<void>((resolve) => {
              server.closeAllConnections();
              server.close(() => resolve());
            }),
        ),
      );
    }
    acceptingObserver.mockRestore();
    listenObserver.mockRestore();
    logSink.end();
    await rm(root, { recursive: true, force: true });
  }
});

async function assertBootstrapSpeechStopError(kind: "held" | "sync" | "terminal"): Promise<void> {
  const root = await mkdtemp(path.join(os.tmpdir(), "b14-bootstrap-speech-error-home-"));
  const speechEntered = deferred();
  const speechReleased = deferred();
  const terminalReleased = deferred();
  const remainingEntered = deferred();
  const remainingReleased = deferred();
  const speechFailure = new Error("bootstrap speech stop failure");
  const terminalFailure = new Error("bootstrap terminal stop failure");
  const events: string[] = [];
  const speechStop = vi.fn(() => {
    expect(pluginStop).not.toHaveBeenCalled();
    expect(httpClose).not.toHaveBeenCalled();
    events.push("speech-enter");
    speechEntered.resolve();
    if (kind === "sync") throw speechFailure;
    return speechReleased.promise.then(() => {
      events.push("speech-reject");
      throw speechFailure;
    });
  });
  const terminalShutdown = vi.fn(async () => {
    events.push("terminal-enter");
    if (kind === "terminal") {
      await terminalReleased.promise;
      events.push("terminal-reject");
      throw terminalFailure;
    }
  });
  // Isolate creation-time maintenance at its module boundaries, never start/listen.
  vi.resetModules();
  vi.doMock("./speech/speech-runtime.js", () => ({
    createSpeechService: () => ({ stop: speechStop }),
  }));
  vi.doMock("./project-call-permissions/project-mitm-ca.js", () => ({
    loadOrCreateMitmCa: () => undefined,
    installMitmCaToMacSystemKeychain: () => {
      throw new Error("This unit must not access the system keychain");
    },
  }));
  vi.doMock("./orchestration-skills/index.js", () => ({
    createOrchestrationSkills: () => ({ autoUpdate: async () => undefined }),
  }));
  vi.doMock("./shared-resource-importer.js", () => ({
    importProviderResourcesOnStartup: () => undefined,
  }));
  vi.doMock("../terminal/terminal-manager-factory.js", () => ({
    createConfiguredTerminalManager: () => ({
      shutdown: terminalShutdown,
      createTerminal: async () => {
        throw new Error("This isolated bootstrap unit must not launch a terminal");
      },
    }),
  }));
  vi.doMock("./managed-processes/managed-processes.js", async (importOriginal) => ({
    ...(await importOriginal<typeof import("./managed-processes/managed-processes.js")>()),
    createManagedProcessRegistry: () => ({
      reapStale: async () => ({ checked: 0, errors: [] }),
    }),
  }));
  vi.doMock("./project-call-permissions/project-network-platform.js", async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("./project-call-permissions/project-network-platform.js")
    >()),
    detectProjectExternalProxyCapability: async () => ({ available: false }),
  }));
  const mockedModules = [
    "./speech/speech-runtime.js",
    "./project-call-permissions/project-mitm-ca.js",
    "./orchestration-skills/index.js",
    "./shared-resource-importer.js",
    "../terminal/terminal-manager-factory.js",
    "./managed-processes/managed-processes.js",
    "./project-call-permissions/project-network-platform.js",
  ];
  const { ProjectIndexService } = await import("./project/project-index-service.js");
  const { WorkspaceReconciliationService } = await import("./workspace-reconciliation-service.js");
  const { PaseoMemoryService } = await import("./memory/memory-service.js");
  const { WorkflowService } = await import("./workflow/service.js");
  const { ScheduleService } = await import("./schedule/service.js");
  const { UnifiedPluginService } = await import("./plugins/unified-plugin-service.js");
  const { PluginHttpServiceManager } = await import("./plugin/plugin-http-service-manager.js");
  const { ProjectEgressProxyServer } =
    await import("./project-call-permissions/project-egress-proxy-server.js");
  const observers = [
    vi.spyOn(ProjectIndexService.prototype, "start").mockImplementation(() => undefined),
    vi.spyOn(WorkspaceReconciliationService.prototype, "start").mockResolvedValue(undefined),
    vi.spyOn(WorkspaceReconciliationService.prototype, "reconcileNow").mockResolvedValue(undefined),
    vi.spyOn(PaseoMemoryService.prototype, "start").mockImplementation(() => undefined),
    vi.spyOn(WorkflowService.prototype, "start").mockResolvedValue(undefined),
    vi.spyOn(ScheduleService.prototype, "start").mockResolvedValue(undefined),
    vi.spyOn(UnifiedPluginService.prototype, "initialize").mockImplementation(() => undefined),
  ];
  const pluginStop = vi
    .spyOn(UnifiedPluginService.prototype, "stopAllPlugins")
    .mockImplementation(async () => {
      events.push("plugin-stop");
    });
  const pluginHttpStop = vi
    .spyOn(PluginHttpServiceManager.prototype, "stop")
    .mockImplementation(async () => {
      events.push("plugin-http-enter");
      remainingEntered.resolve();
      await remainingReleased.promise;
      events.push("plugin-http-complete");
    });
  const proxyStop = vi
    .spyOn(ProjectEgressProxyServer.prototype, "stop")
    .mockImplementation(async () => {
      events.push("proxy-stop");
    });
  const workflowStop = vi.spyOn(WorkflowService.prototype, "stop");
  const scheduleStop = vi.spyOn(ScheduleService.prototype, "stop");
  observers.push(pluginStop, pluginHttpStop, proxyStop, workflowStop, scheduleStop);
  const httpClose = vi.spyOn(Server.prototype, "close");
  const httpDrop = vi.spyOn(Server.prototype, "closeAllConnections");
  const listen = vi.spyOn(Server.prototype, "listen").mockImplementation(() => {
    throw new Error("This isolated bootstrap unit must not listen");
  });
  let daemon: Awaited<ReturnType<typeof createPaseoDaemon>> | undefined;
  let stopping: Promise<void> | undefined;
  let observed: Promise<void> | undefined;
  let settled = false;
  let received: unknown;
  let cleanupProvedByStop = false;
  try {
    const { createPaseoDaemon: createIsolatedDaemon } = await import("./bootstrap.js");
    daemon = await createIsolatedDaemon(
      {
        listen: "127.0.0.1:0",
        paseoHome: root,
        staticDir: root,
        corsAllowedOrigins: [],
        hostnames: true,
        mcpEnabled: false,
        mcpDebug: false,
        agentClients: createTestAgentClients(),
        agentStoragePath: path.join(root, "agents"),
        relayEnabled: false,
        pluginsEnabled: false,
        appBaseUrl: "http://127.0.0.1",
      },
      pino({ level: "silent" }),
    );
    expect(daemon.getListenTarget()).toBeNull();
    stopping = daemon.stop();
    observed = stopping.then(
      () => {
        settled = true;
        return undefined;
      },
      (error: unknown) => {
        settled = true;
        received = error;
        events.push("stop-reject");
      },
    );
    expect(terminalShutdown).toHaveBeenCalledOnce();
    expect(daemon.stop()).toBe(stopping);
    if (kind === "terminal") {
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(speechStop).not.toHaveBeenCalled();
      expect(settled).toBe(false);
      terminalReleased.resolve();
    }
    await within(speechEntered.promise);
    expect(httpClose).not.toHaveBeenCalled();
    if (kind !== "sync") {
      expect(pluginStop).not.toHaveBeenCalled();
      expect(settled).toBe(false);
      expect(daemon.stop()).toBe(stopping);
      speechReleased.resolve();
    }
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(
      pluginHttpStop,
      "speech failure must not skip the remaining owner",
    ).toHaveBeenCalledOnce();
    await within(remainingEntered.promise);
    expect(settled, "stop must join the held remaining owner before propagating").toBe(false);
    expect(httpClose).not.toHaveBeenCalled();
    expect(daemon.stop()).toBe(stopping);
    remainingReleased.resolve();
    await within(observed);
    expect(received).toBe(kind === "terminal" ? terminalFailure : speechFailure);
    expect(pluginStop).toHaveBeenCalledOnce();
    expect(proxyStop).toHaveBeenCalledOnce();
    expect(workflowStop).toHaveBeenCalledOnce();
    expect(scheduleStop).toHaveBeenCalledOnce();
    expect(httpDrop).toHaveBeenCalledOnce();
    expect(httpClose).toHaveBeenCalledOnce();
    expect(speechStop).toHaveBeenCalledOnce();
    expect(terminalShutdown).toHaveBeenCalledOnce();
    expect(listen).not.toHaveBeenCalled();
    expect(events.indexOf("plugin-http-complete")).toBeLessThan(events.indexOf("stop-reject"));
    expect(daemon.stop()).toBe(stopping);
    cleanupProvedByStop = true;
    console.log(
      JSON.stringify({
        phase: "bootstrap-unit-stop-before-teardown",
        kind,
        events,
        cleanupProvedByStop,
        originalErrorIdentity: received === (kind === "terminal" ? terminalFailure : speechFailure),
        httpCloseCalls: httpClose.mock.calls.length,
        unitOnlyNoSocketOrProviderProof: true,
      }),
    );
  } finally {
    terminalReleased.resolve();
    speechReleased.resolve();
    remainingReleased.resolve();
    await observed;
    if (daemon && !stopping) await daemon.stop().catch(() => undefined);
    console.log(
      JSON.stringify({ phase: "bootstrap-unit-fixture-teardown", kind, cleanupProvedByStop }),
    );
    listen.mockRestore();
    httpClose.mockRestore();
    httpDrop.mockRestore();
    for (const observer of observers) observer.mockRestore();
    for (const module of mockedModules) vi.doUnmock(module);
    vi.resetModules();
    await rm(root, { recursive: true, force: true });
  }
}

it("B14 bootstrap speech stop error joins held rejection and concurrent stop through later owners", async () => {
  await assertBootstrapSpeechStopError("held");
});

it("B14 bootstrap speech stop error cleans later owners after a synchronous throw", async () => {
  await assertBootstrapSpeechStopError("sync");
});

it("B14 bootstrap speech stop error preserves terminal admission, join and error priority", async () => {
  await assertBootstrapSpeechStopError("terminal");
});
