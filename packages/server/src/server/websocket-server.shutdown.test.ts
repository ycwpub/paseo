import { createHook } from "node:async_hooks";
import { setImmediate as nextTurn } from "node:timers/promises";
import { expect, test, vi } from "vitest";
import { Session } from "./session.js";
import { canRetainDisconnectedSession, VoiceAssistantWebSocketServer } from "./websocket-server.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { PluginSessionSocket } from "./plugins/session-socket.js";
import { ProviderSnapshotManager } from "./agent/provider-snapshot-manager.js";
import { ClientAccessStore } from "./client-access-store.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Server } from "node:http";
import { EventEmitter } from "node:events";
import pino from "pino";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { createStub, asInternals } from "./test-utils/class-mocks.js";
import { createProviderSnapshotManagerStub } from "./test-utils/session-stubs.js";
import { VoiceSession, type VoiceSessionHost } from "./session/voice/voice-session.js";
import type { StreamingTranscriptionSession } from "./speech/speech-provider.js";
import type { TurnDetectionSession } from "./speech/turn-detection-provider.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

test.each(["unsubscribe", "unsubscribe-later", "detector", "none"] as const)(
  "B14 WS cleanup predecessor joins parsed Session dictation and later provider (%s)",
  async (kind) => {
    const home = await mkdtemp(join(tmpdir(), "b14-session-cleanup-error-source-ws-"));
    const connectEntered = deferred();
    const connectRelease = deferred();
    const providerRelease = deferred();
    const error = new Error("original WS Session cleanup error");
    const laterError = new Error("later WS provider error");
    const counts = { voice: 0, detector: 0, dictation: 0, shared: 0 };
    const agentId = "11111111-1111-4111-8111-111111111111";
    class Stt extends EventEmitter implements StreamingTranscriptionSession {
      readonly requiredSampleRate = 16000;
      async connect() {}
      appendPcm16() {}
      commit() {}
      clear() {}
      close() {
        counts.voice++;
        this.removeAllListeners();
      }
    }
    class Dictation extends Stt {
      async connect() {
        connectEntered.resolve();
        await connectRelease.promise;
      }
      close() {
        counts.dictation++;
        this.removeAllListeners();
      }
    }
    class Detector extends EventEmitter implements TurnDetectionSession {
      readonly requiredSampleRate = 16000;
      async connect() {}
      appendPcm16() {}
      flush() {}
      reset() {}
      close() {
        counts.detector++;
        this.removeAllListeners();
        if (kind === "detector") throw error;
      }
    }
    class Socket extends EventEmitter {
      readyState = 1;
      bufferedAmount = 0;
      closes = 0;
      send(_data: string | ArrayBuffer | Uint8Array, callback?: (error?: Error) => void) {
        callback?.();
      }
      close() {
        this.closes++;
        this.readyState = 3;
        this.emit("close", 1000, "isolated");
      }
      request(message: object) {
        this.emit("message", JSON.stringify({ type: "session", message }));
      }
    }
    const voice = new Stt();
    const dictation = new Dictation();
    const detector = new Detector();
    const shared = {
      id: "isolated",
      createSession: () => voice,
      close() {
        counts.shared++;
      },
    };
    const unsubscribe = vi.fn(() => {
      if (kind.startsWith("unsubscribe")) throw error;
    });
    const http = new Server();
    const provider = createProviderSnapshotManagerStub();
    provider.destroy.mockImplementation(async () => {
      await providerRelease.promise;
      if (kind === "unsubscribe-later") throw laterError;
    });
    const diffDispose = vi.fn();
    const gitDispose = vi.fn(async () => {});
    type Args = ConstructorParameters<typeof VoiceAssistantWebSocketServer>;
    const host = new VoiceAssistantWebSocketServer(
      http,
      pino({ level: "silent" }),
      "predecessor-ws",
      createStub<Args[3]>({
        setAgentAttentionCallback() {},
        subscribe: () => unsubscribe,
        listAgents: () => [],
        listProviderSubagentActivity: () => [],
        getAgent: () => ({ id: agentId, config: {} }),
        reloadAgentSession: async () => ({ id: agentId, config: {} }),
        waitForAgentClose: undefined,
        hasInFlightRun: () => false,
        getMetricsSnapshot: () => ({
          total: 0,
          byLifecycle: {},
          withActiveForegroundTurn: 0,
          timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
        }),
      }),
      createStub<Args[4]>({ list: async () => [], get: async () => undefined }),
      createStub<Args[5]>({}),
      home,
      createStub<Args[7]>({ onApply: () => () => {}, onChange: () => () => {} }),
      null,
      { allowedOrigins: new Set(["*"]) },
      createStub<Args[10]>({ scheduleForWorktree() {}, scheduleForDirectory() {} }),
      undefined,
      createStub<NonNullable<Args[12]>>({
        getReadiness: () => null,
        onReadinessChange: () => () => {},
        resolveStt: () => shared,
        resolveSttLanguage: () => "en",
        resolveTts: () => null,
        resolveDictationStt: () => ({ id: "dictation", createSession: () => dictation }),
        resolveDictationSttLanguage: () => "en",
        resolveTurnDetection: () => ({ id: "detector", createSession: () => detector }),
      }),
      undefined,
      undefined,
      "b14-test",
      undefined,
      undefined,
      undefined,
      createStub<NonNullable<Args[19]>>({}),
      createStub<NonNullable<Args[20]>>({
        subscribe: () => {},
        scheduleRefreshForCwd: () => {},
        getMetrics: () => ({
          checkoutDiffTargetCount: 0,
          checkoutDiffSubscriptionCount: 0,
          checkoutDiffWatcherCount: 0,
          checkoutDiffFallbackRefreshTargetCount: 0,
        }),
        dispose: diffDispose,
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createStub<NonNullable<Args[27]>>({
        registerWorkspace: () => ({ unsubscribe() {} }),
        onSnapshotUpdated: () => ({ unsubscribe() {} }),
        getMetrics: () => ({}),
        dispose: gitDispose,
      }),
      undefined,
      undefined,
      provider.manager,
    );
    const socket = new Socket();
    await host.attachHubSocket(socket, {
      daemonId: "isolated",
      scopes: ["*"],
      agents: {
        create: vi.fn(),
        control: vi.fn(),
        subscribe: () => () => {},
        async invalidateAuthority() {},
      },
    });
    const handled = vi.spyOn(Session.prototype, "handleMessage");
    const cleanup = vi.spyOn(Session.prototype, "cleanup");
    const wss = asInternals<{ wss: { close(): void } }>(host).wss;
    const wssClose = vi.spyOn(wss, "close");
    let closing: Promise<unknown> | undefined;
    try {
      socket.request({ type: "set_voice_mode", enabled: true, agentId });
      await handled.mock.results[0].value;
      const session = handled.mock.contexts[0];
      expect(session).toBeInstanceOf(Session);
      const owners = asInternals<{
        voiceSession: VoiceSession;
        unsubscribeAgentEvents: (() => void) | null;
        terminalController: { dispose(): void };
        workspaceFilesSession: { dispose(): void };
      }>(session);
      expect(owners.voiceSession).toBeInstanceOf(VoiceSession);
      const terminal = vi.spyOn(owners.terminalController, "dispose");
      const files = vi.spyOn(owners.workspaceFilesSession, "dispose");
      socket.request({
        type: "dictation_stream_start",
        dictationId: "held",
        format: "pcm;rate=16000",
      });
      await connectEntered.promise;
      let settled = false;
      closing = host.close().then(
        () => {
          settled = true;
          return undefined;
        },
        (reason: unknown) => {
          settled = true;
          return reason;
        },
      );
      await nextTurn();
      console.log(
        JSON.stringify({
          boundary: "WS",
          kind,
          beforeTeardown: true,
          phase: "held-connect",
          settled,
          counts,
          providerDestroy: provider.destroy.mock.calls.length,
        }),
      );
      expect(settled).toBe(false);
      expect(counts.dictation).toBe(0);
      expect(provider.destroy).not.toHaveBeenCalled();
      expect(terminal).not.toHaveBeenCalled();
      connectRelease.resolve();
      await handled.mock.results[1].value;
      await nextTurn();
      expect(counts).toEqual({ voice: 1, detector: 1, dictation: 1, shared: 0 });
      for (const release of [terminal, files, provider.destroy])
        expect(release).toHaveBeenCalledOnce();
      expect(diffDispose).not.toHaveBeenCalled();
      expect(settled).toBe(false);
      expect(owners.unsubscribeAgentEvents).toBeNull();
      expect(unsubscribe).toHaveBeenCalledOnce();
      for (const listenerOwner of [voice, dictation, detector]) {
        expect(listenerOwner.eventNames()).toEqual([]);
      }
      console.log(
        JSON.stringify({
          boundary: "WS",
          kind,
          beforeTeardown: true,
          phase: "held-later",
          settled,
          counts,
        }),
      );
      providerRelease.resolve();
      expect(await closing).toBe(kind === "none" ? undefined : error);
      expect(cleanup.mock.contexts.filter((s) => s === session)).toHaveLength(1);
      for (const release of [provider.destroy, diffDispose, gitDispose, wssClose]) {
        expect(release).toHaveBeenCalledOnce();
      }
      expect(socket.closes).toBe(1);
      expect(http.listening).toBe(false);
      console.log(
        JSON.stringify({ boundary: "WS", kind, beforeTeardown: true, phase: "joined", counts }),
      );
    } finally {
      connectRelease.resolve();
      providerRelease.resolve();
      await Promise.allSettled(handled.mock.results.map((r) => r.value));
      await closing;
      unsubscribe.mockImplementation(() => {});
      // RED-only teardown is not credited as product cleanup.
      const attemptedSessions = cleanup.mock.contexts.filter(
        (session): session is Session => session instanceof Session,
      );
      for (const session of attemptedSessions) {
        await session.cleanup().catch(() => {});
      }
      if (!wssClose.mock.calls.length) wss.close();
      vi.restoreAllMocks();
      await rm(home, { recursive: true, force: true });
    }
  },
);

test.each(["detector", "transition"] as const)(
  "B14 E1 public WebSocket close joins real Session %s failure and remaining owners",
  async (kind) => {
    const home = await mkdtemp(join(tmpdir(), "b14-lifecycle-error-repair-ws-"));
    const http = new Server();
    const provider = createProviderSnapshotManagerStub();
    const diffDispose = vi.fn();
    const gitDispose = vi.fn(async () => {});
    type Args = ConstructorParameters<typeof VoiceAssistantWebSocketServer>;
    const host = new VoiceAssistantWebSocketServer(
      http,
      pino({ level: "silent" }),
      "e1-ws",
      createStub<Args[3]>({
        setAgentAttentionCallback() {},
        subscribe: () => () => {},
        listAgents: () => [],
        listProviderSubagentActivity: () => [],
        getMetricsSnapshot: () => ({
          total: 0,
          byLifecycle: {},
          withActiveForegroundTurn: 0,
          timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
        }),
      }),
      createStub<Args[4]>({ list: async () => [] }),
      createStub<Args[5]>({}),
      home,
      createStub<Args[7]>({ onApply: () => () => {}, onChange: () => () => {} }),
      null,
      { allowedOrigins: new Set(["*"]) },
      createStub<Args[10]>({ scheduleForWorktree() {}, scheduleForDirectory() {} }),
      undefined,
      undefined,
      undefined,
      undefined,
      "b14-test",
      undefined,
      undefined,
      undefined,
      createStub<NonNullable<Args[19]>>({}),
      createStub<NonNullable<Args[20]>>({
        subscribe: () => {},
        scheduleRefreshForCwd: () => {},
        getMetrics: () => ({
          checkoutDiffTargetCount: 0,
          checkoutDiffSubscriptionCount: 0,
          checkoutDiffWatcherCount: 0,
          checkoutDiffFallbackRefreshTargetCount: 0,
        }),
        dispose: diffDispose,
      }),
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      createStub<NonNullable<Args[27]>>({
        registerWorkspace: () => ({ unsubscribe() {} }),
        onSnapshotUpdated: () => ({ unsubscribe() {} }),
        getMetrics: () => ({}),
        dispose: gitDispose,
      }),
      undefined,
      undefined,
      provider.manager,
    );
    const { attachment } = await attachPlugin(host);
    const [session] = host.listTrustedSessions();
    expect(session).toBeInstanceOf(Session);
    const owners = asInternals<{
      voiceSession: VoiceSession;
      terminalController: { dispose(): void };
      checkoutSession: { cleanup(): void };
      workspaceGitObserver: { dispose(): void };
      workspaceFilesSession: { dispose(): void };
    }>(session);
    const release = deferred();
    const entered = deferred();
    const transitionRelease = deferred();
    const transitionEntered = deferred();
    const error = new Error("actual detector failure through caller");
    let dictationCloses = 0;
    class Stt extends EventEmitter implements StreamingTranscriptionSession {
      readonly requiredSampleRate = 16000;
      async connect() {}
      appendPcm16() {}
      commit() {}
      clear() {}
      close() {
        this.removeAllListeners();
      }
    }
    class Dictation extends Stt {
      async connect() {
        entered.resolve();
        await release.promise;
      }
      close() {
        dictationCloses++;
        super.close();
      }
    }
    class Detector extends EventEmitter implements TurnDetectionSession {
      readonly requiredSampleRate = 16000;
      async connect() {}
      appendPcm16() {}
      flush() {}
      reset() {}
      close() {
        this.removeAllListeners();
        if (kind === "detector") throw error;
      }
    }
    const dictation = new Dictation();
    owners.voiceSession = new VoiceSession({
      host: createStub<VoiceSessionHost>({
        emit() {},
        loadAgent: async (id: string) => {
          if (kind === "transition") {
            transitionEntered.resolve();
            await transitionRelease.promise;
            throw error;
          }
          return { id, config: {} };
        },
        reloadAgentSession: async (id: string) => ({ id, config: {} }),
        hasActiveAgentRun: () => false,
      }),
      logger: pino({ level: "silent" }),
      sessionId: "e1-callers",
      tts: null,
      stt: { id: "voice", createSession: () => new Stt() },
      voice: { turnDetection: { id: "detector", createSession: () => new Detector() } },
      dictation: { stt: { id: "held", createSession: () => dictation } },
    });
    const terminal = vi.spyOn(owners.terminalController, "dispose");
    const checkout = vi.spyOn(owners.checkoutSession, "cleanup");
    const git = vi.spyOn(owners.workspaceGitObserver, "dispose");
    const files = vi.spyOn(owners.workspaceFilesSession, "dispose");
    const wss = asInternals<{ wss: { close(): void } }>(host).wss;
    const wssClose = vi.spyOn(wss, "close");
    const enabling = owners.voiceSession
      .handleSetVoiceMode(true, "11111111-1111-4111-8111-111111111111")
      .catch((reason: unknown) => reason);
    if (kind === "detector") expect(await enabling).toBeUndefined();
    else await transitionEntered.promise;
    const starting = owners.voiceSession.handleDictationStreamStart({
      type: "dictation_stream_start",
      dictationId: "held",
      format: "pcm;rate=16000",
    });
    await entered.promise;
    let settled = false;
    const closing = host.close().catch((reason: unknown) => {
      settled = true;
      return reason;
    });
    try {
      transitionRelease.resolve();
      if (kind === "transition") expect(await enabling).toBe(error);
      await nextTurn();
      const heldSettled = settled;
      release.resolve();
      await starting;
      expect(await closing).toBe(error);
      await attachment.closed;
      expect(heldSettled).toBe(false);
      expect(dictationCloses).toBe(1);
      expect(dictation.eventNames()).toEqual([]);
      for (const dispose of [
        terminal,
        checkout,
        git,
        files,
        provider.destroy,
        diffDispose,
        gitDispose,
        wssClose,
      ]) {
        expect(dispose).toHaveBeenCalledTimes(1);
      }
      expect(host.listTrustedSessions()).toEqual([]);
      expect(http.listening).toBe(false);
    } finally {
      transitionRelease.resolve();
      release.resolve();
      await enabling;
      await starting;
      await closing;
      await attachment.closed;
      for (const [spy, dispose] of [
        [terminal, () => owners.terminalController.dispose()],
        [checkout, () => owners.checkoutSession.cleanup()],
        [git, () => owners.workspaceGitObserver.dispose()],
        [files, () => owners.workspaceFilesSession.dispose()],
        [provider.destroy, () => provider.manager.destroy()],
        [diffDispose, () => diffDispose()],
        [gitDispose, () => gitDispose()],
        [wssClose, () => wss.close()],
      ] as const) {
        if (!spy.mock.calls.length) await dispose();
      }
      vi.restoreAllMocks();
      await rm(home, { recursive: true, force: true });
    }
  },
);

function observeDisconnectGraceTimers() {
  const active = new Map<number, ReturnType<typeof setTimeout>>();
  const allocationsDuringShutdown: number[] = [];
  let stopping = false;
  const hook = createHook({
    init(id, type, _triggerId, resource) {
      if (type !== "Timeout" || !new Error().stack?.includes("detachSocket")) return;
      active.set(id, resource as ReturnType<typeof setTimeout>);
      if (stopping) allocationsDuringShutdown.push(id);
    },
    destroy(id) {
      active.delete(id);
    },
  });
  hook.enable();
  return {
    active,
    allocationsDuringShutdown,
    beginShutdown: () => {
      stopping = true;
    },
    dispose: () => {
      hook.disable();
      // A failing RED must not leave the production leak holding the test worker open.
      for (const timer of active.values()) clearTimeout(timer);
    },
  };
}

async function launchDaemon() {
  const accepting = vi.spyOn(VoiceAssistantWebSocketServer.prototype, "beginAcceptingConnections");
  const daemon = await createTestPaseoDaemon({
    agentClients: {},
    mcpEnabled: false,
    relayEnabled: false,
    pluginsEnabled: false,
  });
  const host = accepting.mock.contexts[0];
  accepting.mockRestore();
  expect(host).toBeInstanceOf(VoiceAssistantWebSocketServer);
  if (!(host instanceof VoiceAssistantWebSocketServer))
    throw new Error("Daemon host was not captured");
  return { daemon, host };
}

function createClient(port: number, clientId: string) {
  return new DaemonClient({
    url: `ws://127.0.0.1:${port}/ws`,
    clientId,
    clientType: "cli",
    reconnect: { enabled: false },
  });
}

test.each(["stopping", "replaced", "removed"] as const)(
  "a %s connection cannot retain a detached session",
  (boundary) => {
    const connection = {};
    const currentConnections = {
      stopping: connection,
      replaced: {},
      removed: undefined,
    };
    expect(
      canRetainDisconnectedSession({
        acceptingConnections: boundary !== "stopping",
        connection,
        currentConnection: currentConnections[boundary],
      }),
    ).toBe(false);
  },
);

test("only the current connection on an accepting host can retain a detached session", () => {
  const connection = {};
  expect(
    canRetainDisconnectedSession({
      acceptingConnections: true,
      connection,
      currentConnection: connection,
    }),
  ).toBe(true);
});

test("client close followed by actual daemon stop cannot allocate late reconnect grace", async () => {
  const { daemon, host } = await launchDaemon();
  const clients = [
    createClient(daemon.port, "shutdown-a"),
    createClient(daemon.port, "shutdown-b"),
  ];
  const cleanup = vi.spyOn(Session.prototype, "cleanup");
  const timers = observeDisconnectGraceTimers();
  const prepare = host.prepareForShutdown.bind(host);
  const shutdown = vi.spyOn(host, "prepareForShutdown").mockImplementation(() => {
    timers.beginShutdown();
    prepare();
  });
  try {
    for (const client of clients) {
      await client.connect();
      await client.getUsageBudget();
    }
    const sessions = host.listTrustedSessions();
    expect(sessions).toHaveLength(2);

    for (const client of clients) await client.close();
    await daemon.daemon.stop();
    await nextTurn();

    expect(timers.allocationsDuringShutdown).toEqual([]);
    expect(timers.active.size).toBe(0);
    expect(host.listTrustedSessions()).toEqual([]);
    for (const session of sessions) {
      expect(cleanup.mock.contexts.filter((context) => context === session)).toHaveLength(1);
    }
  } finally {
    for (const client of clients) await client.close();
    await daemon.close();
    timers.dispose();
    shutdown.mockRestore();
    cleanup.mockRestore();
  }
});

test("an accepting host retains the same session and cancels grace on ordinary reconnect", async () => {
  const { daemon, host } = await launchDaemon();
  const first = createClient(daemon.port, "reconnect");
  const replacement = createClient(daemon.port, "reconnect");
  const cleanup = vi.spyOn(Session.prototype, "cleanup");
  const detach = vi.spyOn(Session.prototype, "clearAgentTimelineSubscription");
  const timers = observeDisconnectGraceTimers();
  try {
    await first.connect();
    await first.getUsageBudget();
    const [session] = host.listTrustedSessions();
    await first.close();
    await vi.waitFor(() => expect(detach).toHaveBeenCalledTimes(1));
    expect(timers.active.size).toBe(1);
    expect([...timers.active.values()][0].hasRef()).toBe(true);
    expect(cleanup).not.toHaveBeenCalled();

    await replacement.connect();
    await replacement.getUsageBudget();
    await nextTurn();

    expect(host.listTrustedSessions()).toEqual([session]);
    expect(timers.active.size).toBe(0);
    expect(cleanup).not.toHaveBeenCalled();
    await daemon.daemon.stop();
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.contexts[0]).toBe(session);
  } finally {
    await first.close();
    await replacement.close();
    await daemon.close();
    timers.dispose();
    cleanup.mockRestore();
    detach.mockRestore();
  }
});

test("detaching one physical source preserves the other source on the same session", async () => {
  const { daemon, host } = await launchDaemon();
  const first = createClient(daemon.port, "shared-session");
  const other = createClient(daemon.port, "shared-session");
  const cleanup = vi.spyOn(Session.prototype, "cleanup");
  const timeline = vi.spyOn(Session.prototype, "clearAgentTimelineSubscription");
  const helper = vi.spyOn(Session.prototype, "detachHelperInstallSource");
  const timers = observeDisconnectGraceTimers();
  try {
    await first.connect();
    await other.connect();
    const [session] = host.listTrustedSessions();
    await first.close();
    await vi.waitFor(() => expect(timeline).toHaveBeenCalledTimes(1));

    expect(helper).toHaveBeenCalledTimes(1);
    expect(helper.mock.contexts[0]).toBe(session);
    expect(timeline.mock.contexts[0]).toBe(session);
    expect(helper.mock.calls[0][0]).toBe(timeline.mock.calls[0][0]);
    expect(host.listTrustedSessions()).toEqual([session]);
    expect(timers.active.size).toBe(0);
    expect(cleanup).not.toHaveBeenCalled();
    await other.getUsageBudget();
  } finally {
    await first.close();
    await other.close();
    await daemon.close();
    timers.dispose();
    cleanup.mockRestore();
    timeline.mockRestore();
    helper.mockRestore();
  }
});

test("a stopping host cleans its last socket without retaining grace before close starts", async () => {
  const { daemon, host } = await launchDaemon();
  const client = createClient(daemon.port, "already-stopping");
  const cleanup = vi.spyOn(Session.prototype, "cleanup");
  const timers = observeDisconnectGraceTimers();
  try {
    await client.connect();
    host.prepareForShutdown();
    timers.beginShutdown();
    await client.close();
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
    expect(host.listTrustedSessions()).toEqual([]);
    expect(timers.allocationsDuringShutdown).toEqual([]);
    expect(timers.active.size).toBe(0);
    await host.close();
    expect(cleanup).toHaveBeenCalledTimes(1);
  } finally {
    await client.close();
    await daemon.close();
    timers.dispose();
    cleanup.mockRestore();
  }
});

async function attachPlugin(
  host: VoiceAssistantWebSocketServer,
  capabilities?: Record<string, unknown>,
) {
  const frames: string[] = [];
  const socket = new PluginSessionSocket({
    send(message, callback) {
      if (message.type === "paseo_frame" && typeof message.data === "string") {
        frames.push(message.data);
      }
      callback?.(null);
      return true;
    },
  });
  const attachment = await host.attachPluginSocket("shutdown-test", socket);
  socket.receive(
    JSON.stringify({
      type: "hello",
      clientId: "plugin:shutdown-test",
      clientType: "cli",
      protocolVersion: 1,
      ...(capabilities ? { capabilities } : {}),
    }),
    false,
  );
  return { socket, attachment, frames };
}

test("shutdown and plugin detach share exactly one real session cleanup", async () => {
  const { daemon, host } = await launchDaemon();
  const { attachment } = await attachPlugin(host);
  const [session] = host.listTrustedSessions();
  const cleanup = vi.spyOn(Session.prototype, "cleanup");
  try {
    await host.close();
    await attachment.closed;
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(cleanup.mock.contexts[0]).toBe(session);
    expect(host.listTrustedSessions()).toEqual([]);
  } finally {
    await daemon.close();
    cleanup.mockRestore();
  }
});

test("a replaced plugin connection cannot unregister the replacement browser source", async () => {
  const { daemon, host } = await launchDaemon();
  const capabilities = { browser_host: { supportedCommands: ["list_tabs"] } };
  const first = await attachPlugin(host, capabilities);
  const replacement = await attachPlugin(host, capabilities);
  const broker = daemon.daemon.browserToolsBroker;
  const cleanup = vi.spyOn(Session.prototype, "cleanup");
  try {
    expect(broker.getRegisteredClientCount()).toBe(1);
    first.socket.peerClosed();
    await first.attachment.closed;
    expect(cleanup).toHaveBeenCalledTimes(1);
    expect(broker.getRegisteredClientCount()).toBe(1);
    expect(host.listTrustedSessions()).toHaveLength(1);

    const requestId = "replacement-only";
    replacement.socket.receive(
      JSON.stringify({
        type: "session",
        message: { type: "ping", requestId, clientSentAt: 1 },
      }),
      false,
    );
    await vi.waitFor(() =>
      expect(
        replacement.frames
          .map((frame) => JSON.parse(frame))
          .filter(
            (frame) =>
              frame.message?.type === "pong" && frame.message.payload.requestId === requestId,
          ),
      ).toHaveLength(1),
    );
    expect(
      first.frames
        .map((frame) => JSON.parse(frame))
        .filter(
          (frame) =>
            frame.message?.type === "pong" && frame.message.payload.requestId === requestId,
        ),
    ).toHaveLength(0);
  } finally {
    first.socket.peerClosed();
    replacement.socket.peerClosed();
    await first.attachment.closed;
    await replacement.attachment.closed;
    await daemon.close();
    cleanup.mockRestore();
  }
});

test("shutdown waits for session cleanup already started by a public plugin disconnect", async () => {
  const { daemon, host } = await launchDaemon();
  const { socket, attachment } = await attachPlugin(host);
  const [session] = host.listTrustedSessions();
  let finish = () => {};
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const originalCleanup = Session.prototype.cleanup;
  const cleanup = vi
    .spyOn(Session.prototype, "cleanup")
    .mockImplementation(async function (this: Session) {
      await originalCleanup.call(this);
      await gate;
    });
  const destroy = vi.spyOn(ProviderSnapshotManager.prototype, "destroy");
  let closing: Promise<void> | undefined;
  try {
    socket.peerClosed();
    await vi.waitFor(() => expect(cleanup).toHaveBeenCalledTimes(1));
    expect(cleanup.mock.contexts[0]).toBe(session);
    expect(host.listTrustedSessions()).toEqual([]);
    closing = host.close();
    await nextTurn();
    expect(destroy).not.toHaveBeenCalled();
    finish();
    await closing;
    await attachment.closed;
    expect(destroy).toHaveBeenCalledTimes(1);
    expect(cleanup).toHaveBeenCalledTimes(1);
  } finally {
    finish();
    await closing;
    await daemon.close();
    cleanup.mockRestore();
    destroy.mockRestore();
  }
});

test.each([false, true])(
  "formal WS close releases history before cleanup (later rejection: %s)",
  async (rejectCleanup) => {
    const intervals: { timer: ReturnType<typeof setInterval>; callback: () => void }[] = [];
    const set = global.setInterval;
    const intervalObserver = vi
      .spyOn(global, "setInterval")
      .mockImplementation((fn, ms, ...args) => {
        const timer = set(fn, ms, ...args);
        if (ms === 3600000 && new Error().stack?.includes("client-access-store.ts")) {
          intervals.push({ timer, callback: () => fn(...args) });
        }
        return timer;
      });
    const listen = Server.prototype.listen;
    const listenObserver = vi.spyOn(Server.prototype, "listen").mockImplementation(function (
      this: Server,
      ...args: unknown[]
    ) {
      if (args[1] === "0.0.0.0") args[1] = "127.0.0.1";
      return Reflect.apply(listen, this, args);
    });
    const { daemon, host } = await launchDaemon();
    const client = createClient(daemon.port, "history-close");
    const start = vi.spyOn(ClientAccessStore.prototype, "startConnection");
    const originalDestroy = ProviderSnapshotManager.prototype.destroy;
    const destroy = vi
      .spyOn(ProviderSnapshotManager.prototype, "destroy")
      .mockImplementation(function (this: ProviderSnapshotManager) {
        if (rejectCleanup) throw new Error("expected later WS cleanup rejection");
        return originalDestroy.call(this);
      });
    let clock: ReturnType<typeof vi.spyOn> | undefined;
    try {
      await client.connect();
      await client.getUsageBudget();
      expect(start).toHaveBeenCalledOnce();
      expect(intervals).toHaveLength(1);
      const closing = host.close();
      const rejected = closing.catch((error: Error) => error);
      const synchronousDestroyed = (intervals[0].timer as unknown as { _destroyed: boolean })
        ._destroyed;
      const result = await rejected;
      if (rejectCleanup)
        expect(result).toMatchObject({ message: "expected later WS cleanup rejection" });
      else expect(result).toBeUndefined();
      const file = join(daemon.paseoHome, "client-access.json");
      const before = readFileSync(file);
      expect(JSON.parse(before.toString()).history[0].disconnectedAt).toBeTypeOf("string");
      clock = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 31 * 86400000);
      intervals[0].callback();
      const after = readFileSync(file);
      console.log(
        JSON.stringify({
          event: "ws-history-product-close",
          pid: process.pid,
          rejectCleanup,
          synchronousDestroyed,
          timer: Number(intervals[0].timer),
          destroyed: (intervals[0].timer as unknown as { _destroyed: boolean })._destroyed,
          callbackMode: "actual retained callback +31d Date.now, not wall-clock",
          physicalHistory: {
            path: file,
            beforeBase64: before.toString("base64"),
            afterBase64: after.toString("base64"),
          },
        }),
      );
      expect(synchronousDestroyed).toBe(true);
      expect(after).toEqual(before);
    } finally {
      clock?.mockRestore();
      destroy.mockRestore();
      await client.close();
      await daemon.close();
      console.log(
        JSON.stringify({
          event: "ws-history-before-fixture-teardown",
          pid: process.pid,
          timers: intervals.map(({ timer }) => ({
            id: Number(timer),
            destroyed: (timer as unknown as { _destroyed: boolean })._destroyed,
          })),
        }),
      );
      // RED-only residual cleanup is not credited to the product owner.
      for (const x of intervals) clearInterval(x.timer);
      console.log(
        JSON.stringify({
          event: "ws-history-after-fixture-teardown",
          pid: process.pid,
          timers: intervals.map(({ timer }) => ({
            id: Number(timer),
            destroyed: (timer as unknown as { _destroyed: boolean })._destroyed,
          })),
        }),
      );
      intervalObserver.mockRestore();
      listenObserver.mockRestore();
      start.mockRestore();
    }
  },
);
