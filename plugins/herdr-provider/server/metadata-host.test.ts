import { mkdtemp, rm } from "node:fs/promises";
import { expect, test } from "vitest";
import {
  ProviderEventSchema,
  type ProviderConnection,
  type ProviderEvent,
  type ProviderRegistration,
} from "@getpaseo/plugin/server/provider";
import { UsageScopeSchema } from "@getpaseo/plugin/server/usage";
import { createPluginWorker } from "../../../packages/server/src/server/plugins/plugin-process.js";
import {
  PluginProcessMessageSchema,
  type PluginProcessMessage,
  type PluginProcessRequest,
} from "../../../packages/server/src/server/plugins/plugin-process-protocol.js";
import { PluginAgentClientRegistry } from "../../../packages/server/src/server/agent/plugin-provider.js";
import { AgentManager } from "../../../packages/server/src/server/agent/agent-manager.js";
import { AgentStorage } from "../../../packages/server/src/server/agent/agent-storage.js";
import { createTestLogger } from "../../../packages/server/src/test-utils/test-logger.js";

test("native metadata crosses the real plugin worker wire, persists titles and preserves handles", async () => {
  const root = await mkdtemp("/private/tmp/herdr-metadata-");
  const logger = createTestLogger();
  const storage = new AgentStorage(root, logger);
  const caps = [
    "prompt.message",
    "session.persistence",
    "session.title",
    "session.native_identity",
  ];
  const inputs: Extract<PluginProcessRequest, { type: "provider.send" }>[] = [];
  let nativeListener: (event: ProviderEvent) => void = () => {};
  const receivers = new Set<(message: PluginProcessRequest) => void>();
  const receive = (message: PluginProcessRequest) => {
    for (const handler of receivers) handler(message);
  };
  const wire: PluginProcessMessage[] = [];
  const listeners = new Set<(event: ProviderEvent) => void>();
  const registration: ProviderRegistration = {
    id: "herdr",
    label: "Herdr",
    command: [process.execPath],
    async connect() {
      return {
        version: 1,
        capabilities: caps,
        async send(input) {
          if (input.type === "catalog")
            nativeListener({
              type: "catalog",
              requestId: input.requestId,
              catalog: { models: [], modes: [], defaultMode: "codex" },
            });
          if (input.type === "session.open") {
            nativeListener({
              type: "session.opened",
              requestId: input.requestId,
              sessionId: input.sessionId,
              cwd: root,
              restoration: "core",
              capabilities: caps,
              persistence: { version: 1, data: { paneId: "pane-1" } },
            });
            nativeListener(
              ProviderEventSchema.parse({
                type: "session.native_identity",
                sessionId: input.sessionId,
                nativeSessionId: "native-1",
              }),
            );
            nativeListener(
              ProviderEventSchema.parse({
                type: "session.title",
                sessionId: input.sessionId,
                title: "Initial native title",
              }),
            );
            nativeListener({
              type: "session.ready",
              requestId: input.requestId,
              sessionId: input.sessionId,
            });
          }
          if (input.type === "session.close") {
            nativeListener({ type: "session.closed", sessionId: input.sessionId });
            nativeListener({ type: "request.completed", requestId: input.requestId });
          }
        },
        onEvent(listener) {
          nativeListener = listener;
          return () => {};
        },
        async close() {},
      };
    },
  };
  const worker = createPluginWorker({
    contribute(server) {
      server.registerProvider(registration);
      return () => {};
    },
    channel: {
      onMessage(handler) {
        receivers.add(handler);
        return () => {
          receivers.delete(handler);
        };
      },
      send(message, callback) {
        const parsed = PluginProcessMessageSchema.parse(JSON.parse(JSON.stringify(message)));
        wire.push(parsed);
        if (
          parsed.type === "paseo_frame" &&
          typeof parsed.data === "string" &&
          JSON.parse(parsed.data).type === "hello"
        ) {
          queueMicrotask(() =>
            receive({
              type: "paseo_frame",
              isBinary: false,
              data: JSON.stringify({
                type: "session",
                message: {
                  type: "status",
                  payload: {
                    status: "server_info",
                    serverId: "metadata-host",
                    hostname: null,
                    version: "0.19.2",
                    features: {},
                  },
                },
              }),
            }),
          );
        }
        if (parsed.type === "provider.event")
          for (const listener of listeners) listener(parsed.event);
        callback?.();
      },
      disconnect() {},
    },
  });
  const proxy: ProviderRegistration = {
    ...registration,
    async connect(request) {
      receive({
        type: "provider.connect",
        providerId: "herdr",
        connectionId: "connection-1",
        request,
      });
      await expect
        .poll(() => wire.some((message) => message.type === "provider.connected"))
        .toBe(true);
      return {
        version: 1,
        capabilities: caps,
        async send(input) {
          const message = {
            type: "provider.send" as const,
            connectionId: "connection-1",
            acceptanceId: String(inputs.length),
            input,
          };
          inputs.push(message);
          receive(message);
        },
        onEvent(listener) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
        async close() {
          receive({ type: "provider.close", connectionId: "connection-1" });
        },
      } satisfies ProviderConnection;
    },
  };
  const registry = new PluginAgentClientRegistry(logger);
  registry.replace([proxy]);
  const manager = new AgentManager({
    logger,
    registry: storage,
    clients: registry.clients(),
    providerDefinitions: { herdr: { enabled: true } },
  });
  let agentId: string | undefined;
  try {
    receive({
      type: "initialize",
      pluginId: "metadata-test",
      bundle: "unused",
      appVersion: "0.19.2",
      pluginDirectory: root,
    });
    await expect.poll(() => wire.some((message) => message.type === "ready")).toBe(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const agent = await Promise.race([
      manager.createAgent({ provider: "herdr", cwd: root }, undefined, { workspaceId: undefined }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Open stalled: ${JSON.stringify(wire)}`)), 2000);
      }),
    ]).finally(() => clearTimeout(timer));
    agentId = agent.id;
    expect((await storage.get(agent.id))?.title).toBe("Initial native title");
    expect(manager.usageSession(agent.id)).toMatchObject({ nativeSessionId: "native-1" });
    const persistence = (await storage.get(agent.id))?.persistence;
    const sessionId = inputs.find((message) => message.input.type === "session.open")?.input;
    if (!sessionId || sessionId.type !== "session.open") throw new Error("No open input");
    const before = manager.usageSession(agent.id)?.sessionKey;
    nativeListener(
      ProviderEventSchema.parse({
        type: "session.native_identity",
        sessionId: sessionId.sessionId,
        nativeSessionId: "native-2",
      }),
    );
    nativeListener(
      ProviderEventSchema.parse({
        type: "session.title",
        sessionId: sessionId.sessionId,
        title: "Updated native title",
      }),
    );
    await expect
      .poll(async () => (await storage.get(agent.id))?.title)
      .toBe("Updated native title");
    expect(manager.usageSession(agent.id)?.sessionKey).not.toBe(before);
    expect(
      UsageScopeSchema.parse({ kind: "session", ...manager.usageSession(agent.id) }),
    ).toMatchObject({ nativeSessionId: "native-2" });
    expect((await storage.get(agent.id))?.persistence).toEqual(persistence);
    nativeListener(
      ProviderEventSchema.parse({
        type: "session.native_identity",
        sessionId: sessionId.sessionId,
        nativeSessionId: null,
      }),
    );
    expect(manager.usageSession(agent.id)?.nativeSessionId).toBeUndefined();
  } finally {
    await worker.shutdown();
    await registry.shutdown();
    if (agentId) await manager.closeAgent(agentId);
    await storage.flush();
    await rm(root, { recursive: true, force: true });
  }
}, 10000);

test("metadata schemas reject empty and malformed native IDs and titles", () => {
  expect(() =>
    ProviderEventSchema.parse({ type: "session.title", sessionId: "s", title: " " }),
  ).toThrow();
  expect(() =>
    ProviderEventSchema.parse({
      type: "session.native_identity",
      sessionId: "s",
      nativeSessionId: "",
    }),
  ).toThrow();
});

test.each(["connection", "neither", "both"])(
  "metadata is accepted only with both negotiated capabilities (%s)",
  async (offered) => {
    const caps = ["prompt.message", "session.persistence"];
    const metadata = ["session.title", "session.native_identity"];
    const connectionCaps =
      offered === "connection" || offered === "both" ? [...caps, ...metadata] : caps;
    const sessionCaps = offered === "both" ? [...caps, ...metadata] : caps;
    let emit: (event: ProviderEvent) => void = () => {};
    let openedId = "";
    const registration: ProviderRegistration = {
      id: "herdr",
      label: "Herdr",
      command: [process.execPath],
      async connect() {
        return {
          version: 1,
          capabilities: connectionCaps,
          async send(input) {
            if (input.type === "catalog")
              emit({
                type: "catalog",
                requestId: input.requestId,
                catalog: { models: [], modes: [] },
              });
            if (input.type === "session.open") {
              openedId = input.sessionId;
              emit({
                type: "session.opened",
                requestId: input.requestId,
                sessionId: openedId,
                cwd: "/tmp",
                restoration: "core",
                capabilities: sessionCaps,
                persistence: { version: 1, data: {} },
              });
              emit({ type: "session.ready", requestId: input.requestId, sessionId: openedId });
            }
            if (input.type === "session.close") {
              emit({ type: "session.closed", sessionId: input.sessionId });
              emit({ type: "request.completed", requestId: input.requestId });
            }
          },
          onEvent(listener) {
            emit = (event) =>
              listener(ProviderEventSchema.parse(JSON.parse(JSON.stringify(event))));
            return () => {};
          },
          async close() {},
        };
      },
    };
    const registry = new PluginAgentClientRegistry(createTestLogger());
    registry.replace([registration]);
    try {
      const session = await registry
        .clients()
        .herdr!.createSession({ provider: "herdr", cwd: "/tmp" });
      const report = (sessionId: string) => {
        emit({ type: "session.native_identity", sessionId, nativeSessionId: "actual-native" });
        emit({ type: "session.title", sessionId, title: "Native title" });
      };
      report("unknown-session");
      expect(session.getNativeTitle?.()).toBeUndefined();
      expect(session.usageSession?.()?.nativeSessionId).toBeUndefined();
      report(openedId);
      expect(session.getNativeTitle?.()).toBe(offered === "both" ? "Native title" : undefined);
      expect(session.usageSession?.()?.nativeSessionId).toBe(
        offered === "both" ? "actual-native" : undefined,
      );
      emit({
        type: "session.runtime_failed",
        sessionId: openedId,
        error: { message: "Native engine exited" },
      });
      expect(session.usageSession?.()?.nativeSessionId).toBeUndefined();
      report(openedId);
      expect(session.usageSession?.()?.nativeSessionId).toBeUndefined();
      await session.close();
      report(openedId);
      expect(session.usageSession?.()).toBeNull();
    } finally {
      await registry.shutdown();
    }
  },
);

test("session cannot select metadata the connection never offered", async () => {
  let listener: (event: ProviderEvent) => void = () => {};
  const registration: ProviderRegistration = {
    id: "herdr",
    label: "Herdr",
    command: [process.execPath],
    async connect() {
      return {
        version: 1,
        capabilities: ["prompt.message"],
        async send(input) {
          if (input.type === "session.open")
            listener({
              type: "session.opened",
              sessionId: input.sessionId,
              requestId: input.requestId,
              cwd: "/tmp",
              restoration: "core",
              capabilities: ["prompt.message", "session.title"],
            });
        },
        onEvent(fn) {
          listener = fn;
          return () => {};
        },
        async close() {},
      };
    },
  };
  const registry = new PluginAgentClientRegistry(createTestLogger());
  registry.replace([registration]);
  try {
    await expect(
      registry.clients().herdr!.createSession({ provider: "herdr", cwd: "/tmp" }),
    ).rejects.toThrow(/unoffered capability/);
  } finally {
    await registry.shutdown();
  }
});
