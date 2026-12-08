import { EventEmitter } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm } from "node:fs/promises";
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
import { asInternals, createStub } from "./test-utils/class-mocks.js";
import { ClientAccessStore } from "./client-access-store.js";
import * as privateFiles from "./private-files.js";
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
  vi.restoreAllMocks();
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

async function createHarness(options: { requireApproval?: boolean } = {}) {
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
      get: () => ({
        clientAccess: { requireApproval: options.requireApproval ?? false },
        externalProxy: { enabled: false },
      }),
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
    expect(
      session.allowsInbound({
        type: "hub.management.daemon.get_status.request",
        requestId: "still-denied",
      }),
    ).toBe(false);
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
  await server.attachExternalSocket(
    socket,
    { transport: "relay" },
    {
      principalId: "newer-protocol",
      permissions: OWNER_PERMISSIONS,
    },
  );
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

interface ClientAccessInternals {
  clientAccessStore: ClientAccessStore;
  clientAccessOperations: Promise<unknown>;
  approveClientAccess(clientId: string): Promise<unknown>;
  setClientAccessPaused(clientId: string, paused: boolean): Promise<unknown>;
  deleteClientAccess(clientId: string): Promise<boolean>;
  listClientAccessEntries(): Promise<unknown[]>;
}

function accessInternals(server: VoiceAssistantWebSocketServer) {
  return asInternals<ClientAccessInternals>(server);
}

function accessGate() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });
  cleanups.push(async () => {
    release();
  });
  return { promise, release };
}

async function receiveExternalHello(server: VoiceAssistantWebSocketServer, clientId: string) {
  const socket = new TestSocket();
  await server.attachExternalSocket(socket, { transport: "relay" });
  socket.receive({ type: "hello", clientId, clientType: "browser", protocolVersion: 1 });
  return socket;
}

const accessRecord = {
  clientId: "async-approval-client",
  clientName: "Async browser",
  clientType: "browser" as const,
  appVersion: null,
  remoteAddress: null,
  remotePort: null,
  transport: "relay" as const,
  peer: "external" as const,
  requestedAt: new Date().toISOString(),
};

test("does not admit a socket closed while its access read is pending", async () => {
  const server = await createHarness();
  const internals = accessInternals(server);
  const store = internals.clientAccessStore;
  const gate = accessGate();
  const get = store.get.bind(store);
  const read = vi.spyOn(store, "get").mockImplementationOnce(async (clientId) => {
    await gate.promise;
    return get(clientId);
  });
  const socket = await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
  socket.close();
  gate.release();
  await internals.clientAccessOperations;
  expect(socket.messages("status")).toEqual([]);
  expect(server.listSessions()).toEqual([]);
  expect(await store.listHistory()).toEqual([]);
  expect(await internals.listClientAccessEntries()).toEqual([]);
});

test("does not admit a socket closed while its approval write is pending", async () => {
  const server = await createHarness({ requireApproval: true });
  const internals = accessInternals(server);
  const socket = await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(() =>
    expect(
      socket.sent.some(
        (frame) =>
          typeof frame === "string" && JSON.parse(frame).type === "connection.approval_required",
      ),
    ).toBe(true),
  );
  const gate = accessGate();
  const write = privateFiles.writePrivateFileAtomic;
  const writes = vi
    .spyOn(privateFiles, "writePrivateFileAtomic")
    .mockImplementationOnce(async (...args) => {
      await gate.promise;
      await write(...args);
    });
  const approval = internals.approveClientAccess(accessRecord.clientId);
  await vi.waitFor(() => expect(writes).toHaveBeenCalledOnce());
  socket.close();
  gate.release();
  await approval;
  expect(socket.messages("status")).toEqual([]);
  expect(server.listSessions()).toEqual([]);
  expect(await internals.clientAccessStore.listHistory()).toEqual([]);
});

test("finalizes durable history when a socket closes during its history write", async () => {
  const server = await createHarness();
  const internals = accessInternals(server);
  const gate = accessGate();
  const write = privateFiles.writePrivateFileAtomic;
  let filePath = "";
  const writes = vi
    .spyOn(privateFiles, "writePrivateFileAtomic")
    .mockImplementationOnce(async (...args) => {
      filePath = args[0];
      await gate.promise;
      await write(...args);
    });
  const socket = await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(() => expect(writes).toHaveBeenCalledOnce());
  socket.close();
  gate.release();
  await internals.clientAccessOperations;
  expect(server.listSessions()).toEqual([]);
  const history = await internals.clientAccessStore.listHistory();
  expect(history).toHaveLength(1);
  expect(history[0]?.disconnectedAt).toEqual(expect.any(String));
  expect(JSON.parse(await readFile(filePath, "utf8")).history[0].disconnectedAt).toEqual(
    expect.any(String),
  );
});

test("serializes approval, pause and revoke while persistence is blocked", async () => {
  const server = await createHarness({ requireApproval: true });
  const internals = accessInternals(server);
  const socket = await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(async () => expect(await internals.listClientAccessEntries()).toHaveLength(1));
  const gate = accessGate();
  const write = privateFiles.writePrivateFileAtomic;
  const writes = vi
    .spyOn(privateFiles, "writePrivateFileAtomic")
    .mockImplementationOnce(async (...args) => {
      await gate.promise;
      await write(...args);
    });
  const approval = internals.approveClientAccess(accessRecord.clientId);
  const pause = internals.setClientAccessPaused(accessRecord.clientId, true);
  const revoke = internals.deleteClientAccess(accessRecord.clientId);
  await vi.waitFor(() => expect(writes).toHaveBeenCalledOnce());
  expect(socket.messages("status")).toEqual([]);
  gate.release();
  await Promise.all([approval, pause, revoke]);
  expect(socket.readyState).toBe(3);
  expect(await internals.clientAccessStore.get(accessRecord.clientId)).toBeNull();
  expect(await internals.listClientAccessEntries()).toEqual([]);
  expect(server.listSessions()).toEqual([]);
});

test("persists implicit-client pause before reconnecting with approval disabled", async () => {
  const server = await createHarness();
  const internals = accessInternals(server);
  const writes = vi.spyOn(privateFiles, "writePrivateFileAtomic");
  const socket = await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(() => expect(socket.messages("status")).toHaveLength(1));
  await internals.setClientAccessPaused(accessRecord.clientId, true);
  expect(socket.readyState).toBe(3);
  expect(await internals.clientAccessStore.isPaused(accessRecord.clientId)).toBe(true);
  const filePath = writes.mock.calls.at(-1)![0];
  expect(JSON.parse(await readFile(filePath, "utf8")).approvedClients).toContainEqual(
    expect.objectContaining({ clientId: accessRecord.clientId, paused: true }),
  );
  const logger = { child: () => logger, info: vi.fn(), warn: vi.fn() };
  const reloaded = new ClientAccessStore(logger as never, filePath);
  expect(await reloaded.isPaused(accessRecord.clientId)).toBe(true);
  await reloaded.close();
  const reconnect = await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(() => expect(reconnect.sent).toHaveLength(1));
  expect(JSON.parse(String(reconnect.sent[0])).type).toBe("connection.approval_required");
  expect(reconnect.messages("status")).toEqual([]);
  expect(server.listSessions()).toEqual([]);
});

test("sends approval success only after the approval is persisted", async () => {
  const server = await createHarness({ requireApproval: true });
  const owner = new TestSocket();
  await server.attachExternalSocket(
    owner,
    { transport: "relay" },
    {
      principalId: "access-owner",
      permissions: OWNER_PERMISSIONS,
      authMethod: "hub",
    },
  );
  owner.receive({ type: "hello", clientId: "owner", clientType: "cli", protocolVersion: 1 });
  await vi.waitFor(() => expect(owner.messages("status")).toHaveLength(1));
  const internals = accessInternals(server);
  await receiveExternalHello(server, accessRecord.clientId);
  await vi.waitFor(async () => expect(await internals.listClientAccessEntries()).toHaveLength(2));
  const gate = accessGate();
  const write = privateFiles.writePrivateFileAtomic;
  let filePath = "";
  const writes = vi
    .spyOn(privateFiles, "writePrivateFileAtomic")
    .mockImplementationOnce(async (...args) => {
      filePath = args[0];
      await gate.promise;
      await write(...args);
    });
  owner.receive({
    type: "session",
    message: {
      type: "daemon.client_access.approve.request",
      clientId: accessRecord.clientId,
      requestId: "durable-approve",
    },
  });
  await vi.waitFor(() => expect(writes).toHaveBeenCalledOnce());
  expect(owner.messages("daemon.client_access.approve.response")).toEqual([]);
  gate.release();
  await vi.waitFor(() =>
    expect(owner.messages("daemon.client_access.approve.response")).toHaveLength(1),
  );
  expect(owner.messages("daemon.client_access.approve.response")[0]?.payload.success).toBe(true);
  expect(JSON.parse(await readFile(filePath, "utf8")).approvedClients).toContainEqual(
    expect.objectContaining({ clientId: accessRecord.clientId, paused: false }),
  );
});
