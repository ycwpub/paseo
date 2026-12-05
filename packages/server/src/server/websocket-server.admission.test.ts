import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, test, vi } from "vitest";
import { VoiceAssistantWebSocketServer } from "./websocket-server.js";
import type { AgentManager } from "./agent/agent-manager.js";
import type { AgentStorage } from "./agent/agent-storage.js";
import type { DownloadTokenStore } from "./file-download/token-store.js";
import type { DaemonConfigStore } from "./daemon-config-store.js";
import type { ScheduleService } from "./schedule/service.js";
import type { CheckoutDiffManager } from "./checkout-diff-manager.js";
import type { WorkspaceAutoName } from "./workspace-auto-name.js";
import type { HubExecutionAgents } from "./hub/daemon-executions.js";
import { createStub } from "./test-utils/class-mocks.js";
import { createProviderSnapshotManagerStub } from "./test-utils/session-stubs.js";
import { createWorkspaceRuntimeStore } from "./workspace-runtime-store/index.js";
import { OWNER_PERMISSIONS } from "./authorization/index.js";
import type { WSInboundMessage } from "./messages.js";
import { parseServerInfoStatusPayload } from "./messages.js";
import { FrameTransport } from "@getpaseo/protocol/frame-transport";
import { CLIENT_CAPS } from "@getpaseo/protocol/client-capabilities";

class TestSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  readonly maxFrameBytes = 256;
  readonly sent: Array<string | Uint8Array | ArrayBuffer> = [];
  send(data: string | Uint8Array | ArrayBuffer): void {
    this.sent.push(data);
  }
  close(code = 1000, reason = ""): void {
    if (this.readyState !== 1) return;
    this.readyState = 3;
    this.emit("close", code, reason);
  }
  receive(message: WSInboundMessage): void {
    this.emit("message", JSON.stringify(message));
  }
  messages(type: string): Array<{ payload: Record<string, unknown> }> {
    return this.sent
      .filter((frame): frame is string => typeof frame === "string")
      .map((frame) => JSON.parse(frame))
      .filter((envelope) => envelope.type === "session" && envelope.message.type === type)
      .map((envelope) => envelope.message);
  }
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function createHarness() {
  const home = await mkdtemp(join(tmpdir(), "paseo-ws-admission-"));
  const httpServer = createServer();
  const server = new VoiceAssistantWebSocketServer(
    httpServer,
    pino({ level: "silent" }),
    "srv-admission",
    createStub<AgentManager>({
      setAgentAttentionCallback() {},
      subscribe: () => () => {},
      onStop: () => () => {},
      getMetricsSnapshot: () => ({
        total: 0,
        byLifecycle: {},
        withActiveForegroundTurn: 0,
        timelineStats: { totalItems: 0, maxItemsPerAgent: 0 },
      }),
    }),
    createStub<AgentStorage>({}),
    createStub<DownloadTokenStore>({}),
    home,
    createStub<DaemonConfigStore>({
      onApply: () => () => {},
      onChange: () => () => {},
      get: () => ({ clientAccess: { requireApproval: false } }),
    }),
    null,
    { allowedOrigins: new Set(["*"]) },
    createStub<WorkspaceAutoName>({
      scheduleForDirectory() {},
      scheduleForWorktree() {},
    }),
    createWorkspaceRuntimeStore(),
    undefined,
    undefined,
    undefined,
    undefined,
    "1.2.3-test",
    undefined,
    undefined,
    undefined,
    createStub<ScheduleService>({}),
    createStub<CheckoutDiffManager>({
      getMetrics: () => ({
        checkoutDiffTargetCount: 0,
        checkoutDiffSubscriptionCount: 0,
        checkoutDiffWatcherCount: 0,
        checkoutDiffFallbackRefreshTargetCount: 0,
      }),
      dispose: async () => {},
    }),
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    createProviderSnapshotManagerStub().manager,
  );
  cleanups.push(async () => {
    await server.close();
    await rm(home, { recursive: true, force: true });
  });
  return server;
}

async function attachAdmittedClient(
  server: VoiceAssistantWebSocketServer,
  clientId: string,
  principalId = "test-principal",
) {
  const socket = new TestSocket();
  await server.attachExternalSocket(
    socket,
    { transport: "relay" },
    {
      principalId,
      permissions: OWNER_PERMISSIONS,
      authMethod: "hub",
    },
  );
  socket.receive({
    type: "hello",
    clientId,
    clientType: "cli",
    protocolVersion: 1,
    sessionPermissions: ["workspace.read"],
  });
  await vi.waitFor(() => expect(socket.messages("status")).toHaveLength(1));
  return socket;
}

test("principal permission updates preserve each hello ceiling", async () => {
  const server = await createHarness();
  await attachAdmittedClient(server, "limited-client");
  const session = server.listSessions()[0]!;
  expect(session.getPermissions()).toEqual(["workspace.read"]);
  server.updatePrincipalPermissions("test-principal", OWNER_PERMISSIONS);
  expect(session.getPermissions()).toEqual(["workspace.read"]);
  server.updatePrincipalPermissions("test-principal", []);
  expect(session.getPermissions()).toEqual([]);
  server.updatePrincipalPermissions("test-principal", OWNER_PERMISSIONS);
  expect(session.getPermissions()).toEqual(["workspace.read"]);
});

test("session-v1 Hub attachment keeps authenticated principal and hello permissions", async () => {
  const server = await createHarness();
  const socket = new TestSocket();
  await server.attachHubSocket(socket, {
    daemonId: "hub-daemon",
    principalId: "hub-relationship:verified",
    sessionProtocol: "session-v1",
    permissions: OWNER_PERMISSIONS,
    agents: createStub<HubExecutionAgents>({ subscribe: () => () => {} }),
  });
  expect(server.listSessions()).toHaveLength(0);
  socket.receive({
    type: "hello",
    clientId: "hub-execution",
    clientType: "hub",
    protocolVersion: 1,
    sessionPermissions: ["workspace.read"],
  });
  await vi.waitFor(() => expect(socket.messages("status")).toHaveLength(1));
  const session = server.listSessions()[0]!;
  expect(session.getHostSourceId()).toBe("hub-relationship:verified");
  expect(session.getPermissions()).toEqual(["workspace.read"]);
  server.updatePrincipalPermissions("hub-relationship:verified", []);
  expect(session.getPermissions()).toEqual([]);
});

test("legacy Hub attachment retains explicit principal and accepts live revocation", async () => {
  const server = await createHarness();
  const socket = new TestSocket();
  await server.attachHubSocket(socket, {
    daemonId: "hub-daemon",
    principalId: "hub-relationship:legacy",
    sessionProtocol: "legacy",
    permissions: OWNER_PERMISSIONS,
    agents: createStub<HubExecutionAgents>({ subscribe: () => () => {} }),
  });
  const session = server.listSessions()[0]!;
  expect(session.getHostSourceId()).toBe("hub-relationship:legacy");
  server.updatePrincipalPermissions("hub-relationship:legacy", ["workspace.read"]);
  expect(session.getPermissions()).toEqual(["workspace.read"]);
});

test.each(["legacy", "session-v1"] as const)(
  "%s Hub retains exact RPC scope limits alongside permissions",
  async (sessionProtocol) => {
    const server = await createHarness();
    const socket = new TestSocket();
    await server.attachHubSocket(socket, {
      daemonId: "limited-hub",
      principalId: "hub-exact-grant",
      sessionProtocol,
      permissions: OWNER_PERMISSIONS,
      scopes: ["ping", "pong"],
      agents: createStub<HubExecutionAgents>({ subscribe: () => () => {} }),
    });
    if (sessionProtocol === "session-v1") {
      socket.receive({
        type: "hello",
        clientId: "limited-hub-client",
        clientType: "hub",
        protocolVersion: 1,
      });
      await vi.waitFor(() => expect(server.listSessions()).toHaveLength(1));
    }
    const session = server.listSessions()[0]!;
    socket.receive({
      type: "session",
      message: { type: "ping", requestId: "allowed", clientSentAt: 1 },
    });
    socket.receive({
      type: "session",
      message: {
        type: "hub.management.daemon.get_status.request",
        requestId: "denied",
      },
    });
    await vi.waitFor(() => expect(socket.messages("pong")).toHaveLength(1));
    await vi.waitFor(() => expect(socket.messages("rpc_error")).toHaveLength(1));
    expect(socket.messages("rpc_error")).toContainEqual({
      type: "rpc_error",
      payload: {
        requestId: "denied",
        requestType: "hub.management.daemon.get_status.request",
        error: "Session is not authorized for hub.management.daemon.get_status.request",
        code: "access_denied",
      },
    });
    server.updatePrincipalPermissions("hub-exact-grant", OWNER_PERMISSIONS);
    expect(session.allowsInbound({
      type: "hub.management.daemon.get_status.request",
      requestId: "still-denied",
    })).toBe(false);
  },
);

test("principal revocation closes admitted host channels", async () => {
  const server = await createHarness();
  const socket = await attachAdmittedClient(server, "host-link-client");
  socket.receive({
    type: "session",
    message: {
      type: "hosts.link.open.request",
      requestId: "open-channel",
      channelId: "host-channel",
    },
  });
  await vi.waitFor(() => expect(socket.messages("hosts.link.open.response")).toHaveLength(1));
  server.updatePrincipalPermissions("test-principal", []);
  await vi.waitFor(() => expect(socket.messages("hosts.route.closed")).toHaveLength(1));
  expect(socket.messages("hosts.route.closed")[0]!.payload.code).toBe("permission_denied");
});

test("advertises implemented main session capabilities", async () => {
  const server = await createHarness();
  const socket = await attachAdmittedClient(server, "capability-client");
  const info = parseServerInfoStatusPayload(socket.messages("status")[0]!.payload);
  expect(info?.features).toMatchObject({
    providerInstallation: true,
    providerOptionControls: true,
    diffSubscription: true,
    agentRequestReceipts: true,
    workspaceRequestReceipts: true,
    creationLifecycle: true,
    terminalCollection: true,
    workspaceSetupRun: true,
    workspaceSetupObservation: true,
    connectedClients: true,
    connectedHosts: true,
    hostMultiplexing: true,
    workspaceBaseBranch: true,
    checkoutWorktreeList: true,
    workspaceArchiveUndo: true,
    fileByteWrites: true,
    explicitEventSubscriptions: true,
    timelineFreshnessCheck: true,
  });
});

test("tool host operations use the daemon-owned host directory", async () => {
  const server = await createHarness();
  expect(await server.toolHosts().directory()).toMatchObject({
    self: { serverId: "srv-admission" },
    hosts: [],
  });
  await expect(
    server.toolHosts().use("missing-host", async () => "must-not-run"),
  ).rejects.toMatchObject({ code: "host_unknown" });
});

test("negotiates a newer hello protocol down to the supported version", async () => {
  const server = await createHarness();
  const socket = new TestSocket();
  await server.attachExternalSocket(socket, { transport: "relay" }, {
    principalId: "newer-protocol",
    permissions: OWNER_PERMISSIONS,
  });
  socket.receive({
    type: "hello",
    clientId: "newer-client",
    clientType: "cli",
    protocolVersion: 2,
  });
  await vi.waitFor(() => expect(socket.messages("status")).toHaveLength(1));
  const info = parseServerInfoStatusPayload(socket.messages("status")[0]!.payload);
  expect(info?.protocolVersion).toBe(1);
  expect(socket.readyState).toBe(1);
});

test("negotiates chunk transport after the plain hello response", async () => {
  const server = await createHarness();
  const socket = new TestSocket();
  await server.attachExternalSocket(
    socket,
    { transport: "relay" },
    {
      principalId: "chunk-principal",
      permissions: OWNER_PERMISSIONS,
      authMethod: "hub",
    },
  );
  socket.receive({
    type: "hello",
    clientId: "chunk-client",
    clientType: "cli",
    protocolVersion: 1,
    capabilities: { [CLIENT_CAPS.binaryChunkingV1]: true },
  });
  await vi.waitFor(() => expect(socket.messages("status")).toHaveLength(1));
  const content = "test-frame-content".repeat(100);
  const start = socket.sent.length;
  server.broadcast({
    type: "session",
    message: {
      type: "status",
      payload: { status: "error", message: content },
    },
  });
  const delivered: Array<string | Uint8Array> = [];
  const receiver = new FrameTransport({
    frameBytes: socket.maxFrameBytes,
    send() {},
    deliver: (message) => {
      delivered.push(message);
    },
  });
  receiver.enabled = true;
  let consumed = start;
  await vi.waitFor(() => {
    for (; consumed < socket.sent.length; consumed++) {
      const frame = socket.sent[consumed]!;
      receiver.receive(typeof frame === "string" ? frame : new Uint8Array(frame));
    }
    expect(delivered).toHaveLength(1);
  });
  const frames = socket.sent.slice(start);
  expect(
    frames.every((frame) => typeof frame !== "string" && frame.byteLength <= socket.maxFrameBytes),
  ).toBe(true);
  expect(JSON.parse(String(delivered[0])).message.payload.message).toBe(content);
  receiver.close();
});
