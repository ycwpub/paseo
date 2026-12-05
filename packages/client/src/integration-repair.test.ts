import { afterEach, expect, test, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "./daemon-client.js";
import { DaemonClientCore } from "./daemon-client-core.js";
import { createPaseoApi } from "./index.js";
import { strictProtocolCodec } from "./daemon-protocol-codec-strict.js";
import { ChunkedTransport } from "@getpaseo/protocol/chunked-transport";

const clients: DaemonClient[] = [];
afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
});

function createHarness(features: Record<string, boolean> = {}) {
  const sent: Array<string | Uint8Array | ArrayBuffer> = [];
  let receive: (data: unknown) => void = () => {};
  let open: () => void = () => {};
  const transport: DaemonTransport = {
    send: (frame) => {
      sent.push(frame);
    },
    close: vi.fn(),
    onOpen: (handler) => {
      open = handler;
      return () => {};
    },
    onMessage: (handler) => {
      receive = handler;
      return () => {};
    },
    onClose: () => () => {},
    onError: () => () => {},
  };
  const client = new DaemonClient({
    url: "ws://integration.test",
    clientId: "integration-repair",
    transportFactory: () => transport,
    reconnect: { enabled: false },
  });
  clients.push(client);
  const message = (value: unknown) => receive(JSON.stringify({ type: "session", message: value }));
  return {
    client,
    transport,
    sent,
    message,
    request() {
      const frame = sent.at(-1);
      if (typeof frame !== "string") throw new Error("Expected a JSON request");
      return JSON.parse(frame).message;
    },
    async connect() {
      const connected = client.connect();
      open();
      message({
        type: "status",
        payload: {
          status: "server_info",
          serverId: "integration-host",
          hostname: null,
          version: null,
          features,
        },
      });
      await connected;
      sent.length = 0;
    },
  };
}

test("public client uses the canonical core and retains feature delegates", () => {
  const { client } = createHarness();
  expect(client).toBeInstanceOf(DaemonClientCore);
  for (const method of [
    "observeAgents",
    "observeWorkspaces",
    "listHosts",
    "createAssistant",
    "listTeams",
    "listMcpServers",
    "listSkills",
    "workflowRun",
    "loopRun",
    "createChatRoom",
    "listSecurityRequestHistory",
    "listDaemonClientAccess",
    "openBrowserProxyLease",
  ] as const) {
    expect(client[method], method).toBeTypeOf("function");
  }
  expect(client.helperInstall).toBeDefined();
});

test("API disposal releases its local listeners without closing the shared client", async () => {
  const harness = createHarness();
  await harness.connect();
  const first = createPaseoApi(harness.client);
  const second = createPaseoApi(harness.client);
  const firstUpdate = vi.fn();
  const secondUpdate = vi.fn();
  first.agents.subscribe(firstUpdate);
  second.agents.subscribe(secondUpdate);
  await first.dispose();
  harness.message({
    type: "agent_update",
    payload: { kind: "remove", agentId: "agent-removed" },
  });
  expect(firstUpdate).not.toHaveBeenCalled();
  expect(secondUpdate).toHaveBeenCalledOnce();
  expect(harness.client.isConnected).toBe(true);
  expect(harness.transport.close).not.toHaveBeenCalled();
  expect(() => first.agents.subscribe(vi.fn())).toThrow("disposed");
  await second.dispose();
});

test("API signal owns listeners and exposes hosts and terminals", async () => {
  const harness = createHarness();
  await harness.connect();
  const controller = new AbortController();
  const api = createPaseoApi(harness.client, { signal: controller.signal });
  const update = vi.fn();
  api.agents.subscribe(update);
  expect(api.hosts.list).toBeTypeOf("function");
  expect(api.terminals.list).toBeTypeOf("function");
  controller.abort();
  await api.dispose();
  harness.message({
    type: "agent_update",
    payload: { kind: "remove", agentId: "agent-removed" },
  });
  expect(update).not.toHaveBeenCalled();
  expect(harness.client.isConnected).toBe(true);
});

test("owned directory updates stay within their API scope and release exactly once", async () => {
  const harness = createHarness({ ownedSubscriptions: true });
  await harness.connect();
  const first = createPaseoApi(harness.client);
  const second = createPaseoApi(harness.client);
  const firstUpdate = vi.fn();
  const secondUpdate = vi.fn();
  first.agents.subscribe(firstUpdate);
  second.agents.subscribe(secondUpdate);
  const listed = first.agents.list({ subscribe: {} });
  const request = harness.request();
  harness.message({
    type: "fetch_agents_response",
    payload: {
      requestId: request.requestId,
      subscriptionId: "first-directory",
      entries: [],
      pageInfo: { nextCursor: null, prevCursor: null, hasMore: false },
    },
  });
  await listed;
  harness.message({
    type: "agent_update",
    payload: { subscriptionId: "first-directory", kind: "remove", agentId: "agent-removed" },
  });
  expect(firstUpdate).toHaveBeenCalledOnce();
  expect(secondUpdate).not.toHaveBeenCalled();
  const disposal = first.dispose();
  await vi.waitFor(() => {
    expect(harness.request().type).toBe("subscription.release.request");
  });
  const release = harness.request();
  expect(release).toMatchObject({
    type: "subscription.release.request",
    subscriptionId: "first-directory",
  });
  harness.message({
    type: "subscription.release.response",
    payload: { requestId: release.requestId, subscriptionId: "first-directory" },
  });
  await disposal;
  const frameCount = harness.sent.length;
  await first.dispose();
  expect(harness.sent).toHaveLength(frameCount);
  await second.dispose();
  expect(harness.client.isConnected).toBe(true);
});

test("legacy agent creation serializes assistant, team and explicit empty resource selections", async () => {
  const harness = createHarness();
  await harness.connect();
  const created = harness.client.createAgent({
    provider: "codex",
    cwd: "/repo",
    assistantId: "assistant",
    teamId: "team",
    selectedMcpServerIds: [],
    selectedSkillIds: ["skill"],
    initialPrompt: "Keep this prompt",
  });
  await Promise.resolve();
  expect(harness.request()).toMatchObject({
    type: "create_agent_request",
    assistantId: "assistant",
    teamId: "team",
    selectedMcpServerIds: [],
    selectedSkillIds: ["skill"],
    initialPrompt: "Keep this prompt",
  });
  expect(harness.request().config).not.toHaveProperty("assistantId");
  expect(harness.request().config).not.toHaveProperty("selectedMcpServerIds");
  harness.message({
    type: "status",
    payload: {
      status: "agent_create_failed",
      requestId: harness.request().requestId,
      error: "creation sentinel",
    },
  });
  await expect(created).rejects.toThrow("creation sentinel");
});

test("modern API creation preserves feature selections outside the agent config", async () => {
  const harness = createHarness({ creationLifecycle: true });
  await harness.connect();
  const api = createPaseoApi(harness.client);
  const created = api.agents.create({
    config: { provider: "codex/default" },
    cwd: "/repo",
    idempotencyKey: "feature-creation",
    assistantId: "assistant",
    teamId: "team",
    selectedMcpServerIds: ["mcp"],
    selectedSkillIds: [],
    prompt: "Start once",
  });
  await Promise.resolve();
  const request = harness.request();
  expect(request).toMatchObject({
    type: "agent.create.request",
    idempotencyKey: "feature-creation",
    assistantId: "assistant",
    teamId: "team",
    selectedMcpServerIds: ["mcp"],
    selectedSkillIds: [],
    initialPrompt: "Start once",
  });
  expect(request.config).not.toHaveProperty("teamId");
  harness.message({
    type: "agent.create.response",
    payload: { requestId: request.requestId, agent: null, error: "modern sentinel" },
  });
  await expect(created).rejects.toThrow("modern sentinel");
  await api.dispose();
});

test("workspace initial-agent creation retains feature context and empty selections", async () => {
  const harness = createHarness({ creationLifecycle: true });
  await harness.connect();
  const creation = harness.client.createWorkspace({
    idempotencyKey: "feature-workspace",
    source: { kind: "directory", path: "/repo" },
    agent: {
      provider: "codex",
      cwd: "/repo",
      assistantId: "assistant",
      teamId: "team",
      selectedMcpServerIds: [],
      selectedSkillIds: ["skill"],
    },
  });
  const request = harness.request();
  expect(request).toMatchObject({
    type: "workspace.create.request",
    agent: {
      assistantId: "assistant",
      teamId: "team",
      selectedMcpServerIds: [],
      selectedSkillIds: ["skill"],
    },
  });
  expect(request.agent.config).not.toHaveProperty("assistantId");
  harness.message({
    type: "workspace.create.response",
    payload: {
      requestId: request.requestId,
      workspace: null,
      setupTerminalId: null,
      error: "workspace sentinel",
    },
  });
  expect(await creation).toMatchObject({ error: "workspace sentinel" });
});

test("strict codec accepts canonical feature envelopes and rejects malformed offers", () => {
  expect(
    strictProtocolCodec.validateOutbound({
      type: "connection.approval_required",
      message: "Approval pending",
    }).success,
  ).toBe(true);
  expect(
    strictProtocolCodec.validateOutbound({
      type: "transport.direct_offer",
      candidates: ["ws://direct.test"],
      expiresAt: "2026-12-05T22:00:00.000Z",
    }).success,
  ).toBe(true);
  expect(
    strictProtocolCodec.validateOutbound({
      type: "transport.direct_offer",
      candidates: [],
      expiresAt: "not-a-date",
    }).success,
  ).toBe(false);
});

test("direct activation rebinds outbound traffic and chunked receive to the new transport", async () => {
  const harness = createHarness({ binaryChunkingV1: true });
  await harness.connect();
  const sent: unknown[] = [];
  let receive: (data: unknown) => void = () => {};
  const direct: DaemonTransport = {
    ...harness.transport,
    send: (frame) => {
      sent.push(frame);
    },
    onMessage: (handler) => {
      receive = handler;
      return () => {};
    },
    close: vi.fn(),
  };
  const serverInfo = harness.client.getLastServerInfoMessage()!;
  const activation = harness.client as unknown as {
    activateDirectUpgradeTransport(
      transport: DaemonTransport,
      candidate: string,
      info: typeof serverInfo,
    ): void;
  };
  activation.activateDirectUpgradeTransport(direct, "ws://direct.test", serverInfo);
  expect(harness.transport.close).toHaveBeenCalledOnce();
  expect(harness.client.getConnectionTransport()).toMatchObject({
    type: "direct",
    upgradedFromRelay: true,
  });
  const read = harness.client.listTeams();
  const request = JSON.parse(sent.at(-1) as string).message;
  expect(request.type).toBe("team.list.request");
  const sender = new ChunkedTransport({
    frameBytes: 128,
    send: (frame) => receive(frame),
    deliver: () => {},
  });
  sender.enabled = true;
  await sender.send(
    JSON.stringify({
      type: "session",
      message: {
        type: "team.list.response",
        payload: { requestId: request.requestId, teams: [], error: "x".repeat(512) },
      },
    }),
  );
  expect(await read).toMatchObject({ teams: [] });
  sender.close();
  expect(harness.sent).toHaveLength(0);
});

test.each([
  ["listAssistants", "assistant.list.request"],
  ["listTeams", "team.list.request"],
  ["listMcpServers", "mcp.list.request"],
  ["listSkills", "skill.list.request"],
  ["listChatRooms", "chat/list"],
  ["workflowList", "workflow/list"],
  ["loopList", "loop/list"],
  ["listDaemonClientAccess", "daemon.client_access.list.request"],
] as const)("canonical facade dispatches the %s feature RPC", async (method, type) => {
  const harness = createHarness();
  await harness.connect();
  const operation = harness.client[method]();
  const request = harness.request();
  expect(request.type).toBe(type);
  harness.message({
    type: "rpc_error",
    payload: { requestId: request.requestId, requestType: type, error: "feature sentinel" },
  });
  await expect(operation).rejects.toThrow("feature sentinel");
});
