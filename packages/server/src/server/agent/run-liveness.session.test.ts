import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { Session, type SessionOptions } from "../session.js";
import type { AgentManagerEvent, ManagedAgent } from "./agent-manager.js";
import type { SessionInboundMessage, SessionOutboundMessage } from "../messages.js";
import {
  AgentSnapshotPayloadSchema,
  SessionOutboundMessageSchema,
} from "@getpaseo/protocol/messages";
import {
  asAgentManager,
  asAgentStorage,
  asDownloadTokenStore,
  asPushNotifications,
  asScheduleService,
  asCheckoutDiffManager,
  asWorkspaceGitService,
  asDaemonConfigStore,
  createProviderSnapshotManagerStub,
} from "../test-utils/session-stubs.js";
import { createStub } from "../test-utils/class-mocks.js";

const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()));
});

async function fixture(scopes = ["*"]) {
  const home = await mkdtemp(join(tmpdir(), "paseo-r1-session-"));
  let config = { enabled: true, inactivityMs: 1000, checkIntervalMs: 100 };
  let callback!: (event: AgentManagerEvent) => void;
  const liveness = {
    runId: "run",
    runtimeGeneration: 1,
    turnId: "turn",
    lastProgressAt: new Date(1000).toISOString(),
    stalled: true,
  };
  const agent = {
    id: "a",
    provider: "codex",
    cwd: home,
    runLiveness: liveness,
    config: {},
    lifecycle: "running",
    activeTurnId: "turn",
    createdAt: new Date(1000),
    updatedAt: new Date(1000),
    lastUserMessageAt: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: new Map(),
    persistence: null,
    labels: {},
    attention: { requiresAttention: false },
    waitState: { reason: "provider", subtype: "capacity", since: new Date(1000).toISOString() },
  };
  const targeted: Array<{ source: object; message: SessionOutboundMessage }> = [];
  const broadcast: SessionOutboundMessage[] = [];
  const session = new Session({
    clientId: "r1",
    paseoHome: home,
    scopes,
    logger: pino({ level: "silent" }),
    onMessage: (message) => broadcast.push(message),
    onMessageToSource: (source, message) => targeted.push({ source, message }),
    downloadTokenStore: asDownloadTokenStore(),
    pushNotifications: asPushNotifications(),
    agentManager: asAgentManager({
      listAgents: () => [],
      listProviderSubagentActivity: () => [],
      getAgent: () => agent,
      getRunLivenessConfig: () => config,
      configureRunLiveness: (next) => (config = next),
      subscribe: (fn) => {
        callback = fn;
        return () => {};
      },
    }),
    agentStorage: asAgentStorage({ list: async () => [], get: async () => undefined }),
    projectRegistry: createStub<SessionOptions["projectRegistry"]>({
      list: async () => [],
      get: async () => null,
      subscribeToMutations: () => () => {},
    }),
    workspaceRegistry: createStub<SessionOptions["workspaceRegistry"]>({
      list: async () => [],
      get: async () => null,
      subscribeToMutations: () => () => {},
    }),
    scheduleService: asScheduleService(),
    checkoutDiffManager: asCheckoutDiffManager({}),
    workspaceGitService: asWorkspaceGitService({}),
    daemonConfigStore: asDaemonConfigStore({
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    stt: null,
    tts: null,
    terminalManager: null,
  });
  cleanup.push(async () => {
    await session.cleanup();
    await rm(home, { recursive: true, force: true });
  });
  const source = {};
  return {
    session,
    targeted,
    broadcast,
    source,
    agent,
    liveness,
    emit: () =>
      callback({
        type: "run_liveness_reminder",
        reminder: {
          id: "run-stalled:1:run",
          agentId: "a",
          liveness,
          wait: { subtype: "capacity", code: "serverOverloaded" },
        },
      }),
    send: (type: string, extra: object = {}) =>
      session.handleMessage({ type, requestId: "r1", ...extra } as SessionInboundMessage, source),
  };
}

it("R1 actual Session validates and targets liveness configuration without altering old wire", async () => {
  const f = await fixture();
  await f.send("run_liveness.config.get.request");
  expect(f.targeted.at(-1)).toMatchObject({
    source: f.source,
    message: {
      type: "run_liveness.config.get.response",
      payload: { requestId: "r1", config: { inactivityMs: 1000 } },
    },
  });
  const config = { enabled: false, inactivityMs: 2345, checkIntervalMs: 200 };
  await f.send("run_liveness.config.set.request", { config });
  expect(f.targeted.at(-1)?.message).toMatchObject({ payload: { config } });
  await f.send("run_liveness.config.set.request", { config: { ...config, inactivityMs: 0 } });
  expect(f.broadcast.findLast((message) => message.type === "rpc_error")).toMatchObject({
    type: "rpc_error",
  });
  const denied = await fixture([]);
  await denied.send("run_liveness.config.get.request");
  expect(denied.broadcast.at(-1)).toMatchObject({
    type: "rpc_error",
    payload: { code: "access_denied" },
  });
  const old = {
    id: "a",
    provider: "codex",
    cwd: "/tmp",
    status: "running",
    createdAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    labels: {},
    model: null,
    lastUserMessageAt: null,
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
  };
  expect(AgentSnapshotPayloadSchema.parse(old)).not.toHaveProperty("runLiveness");
  expect(AgentSnapshotPayloadSchema.parse({ ...old, runLiveness: f.liveness }).runLiveness).toEqual(
    f.liveness,
  );
  const payload = await (
    f.session as unknown as {
      buildAgentPayload(agent: ManagedAgent): Promise<unknown>;
    }
  ).buildAgentPayload(f.agent as unknown as ManagedAgent);
  expect(AgentSnapshotPayloadSchema.parse(payload)).toMatchObject({
    runLiveness: f.liveness,
    waitState: { reason: "provider", subtype: "capacity" },
  });
});

it("R1 actual Session emits only current live reminders to capable sources, never replay on reconnect", async () => {
  const f = await fixture();
  const oldSource = {};
  f.session.updateClientCapabilities({ run_liveness: true }, f.source);
  f.session.updateClientCapabilities({}, oldSource);
  f.emit();
  await vi.waitFor(() =>
    expect(f.targeted.some((entry) => entry.message.type === "run_liveness.reminder")).toBe(true),
  );
  const reminders = () =>
    f.targeted.filter((entry) => entry.message.type === "run_liveness.reminder");
  expect(reminders()).toHaveLength(1);
  expect(reminders()[0]?.source).toBe(f.source);
  expect(SessionOutboundMessageSchema.parse(reminders()[0]!.message)).toMatchObject({
    payload: { id: "run-stalled:1:run", liveness: f.liveness },
  });
  f.session.clearAgentTimelineSubscription(f.source);
  f.session.updateClientCapabilities({ run_liveness: true }, {});
  expect(reminders()).toHaveLength(1);
  f.agent.runLiveness = { ...f.liveness, runId: "replacement" };
  f.emit();
  expect(reminders()).toHaveLength(1);
  await f.session.cleanup();
  f.emit();
  expect(reminders()).toHaveLength(1);
  expect(f.broadcast.filter((entry) => entry.type === "run_liveness.reminder")).toHaveLength(0);
});

it("R1 Session waits for the snapshot before reminder and cannot grant a reconnect historical delivery", async () => {
  const f = await fixture();
  f.session.updateClientCapabilities({ run_liveness: true }, f.source);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  const updates = (
    f.session as unknown as { agentUpdates: { forwardLiveAgent: () => Promise<void> } }
  ).agentUpdates;
  updates.forwardLiveAgent = () => pending;
  f.emit();
  expect(f.targeted.filter((entry) => entry.message.type === "run_liveness.reminder")).toHaveLength(
    0,
  );
  f.session.clearAgentTimelineSubscription(f.source);
  f.session.updateClientCapabilities({ run_liveness: true }, {});
  release();
  await Promise.resolve();
  await Promise.resolve();
  expect(f.targeted.filter((entry) => entry.message.type === "run_liveness.reminder")).toHaveLength(
    0,
  );
});

it("R1 Session suppresses a queued reminder when permission arrives before snapshot delivery", async () => {
  const f = await fixture();
  f.session.updateClientCapabilities({ run_liveness: true }, f.source);
  let release!: () => void;
  const updates = (
    f.session as unknown as {
      agentUpdates: { forwardLiveAgent: () => Promise<void> };
    }
  ).agentUpdates;
  updates.forwardLiveAgent = () =>
    new Promise<void>((resolve) => {
      release = resolve;
    });
  f.emit();
  f.agent.pendingPermissions.set("permission", { kind: "tool" });
  release();
  await Promise.resolve();
  await Promise.resolve();
  expect(f.targeted.filter((entry) => entry.message.type === "run_liveness.reminder")).toHaveLength(
    0,
  );
});
