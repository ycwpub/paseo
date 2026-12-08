import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { expect, it, vi } from "vitest";
import { DaemonClient, type DaemonTransport } from "../../../../client/src/daemon-client.js";
import { AgentManager } from "../../../../server/src/server/agent/agent-manager.js";
import { AgentStorage } from "../../../../server/src/server/agent/agent-storage.js";
import type {
  AgentClient,
  AgentSession,
  AgentStreamEvent,
} from "../../../../server/src/server/agent/agent-sdk-types.js";
import { recoveryFileIO } from "../../../../server/src/server/agent/confirmed-recovery-store.js";
import { Session, type SessionOptions } from "../../../../server/src/server/session.js";
import type {
  SessionInboundMessage,
  SessionOutboundMessage,
} from "../../../../server/src/server/messages.js";
import { createStub } from "../../../../server/src/server/test-utils/class-mocks.js";
import { createTestLogger } from "../../../../server/src/test-utils/test-logger.js";
import { createAgentCommand } from "./index.js";

const connection = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock("../../utils/client.js", () => ({
  getDaemonHost: () => "controlled-local-wire",
  connectToDaemon: connection.connect,
}));

type Fault = "projection" | "restoration" | "receipt";
const privateInput = "PRIVATE original input / actor / resource / token";
const diagnostic = {
  projection: `${privateInput}: post-acceptance projection failed`,
  restoration: `${privateInput}: native model restoration failed`,
  receipt: `${privateInput}: receipt directory durability unknown`,
};

async function fixture(fault: Fault) {
  const home = mkdtempSync(
    join(process.env.RECOVERY_PUBLIC_EVIDENCE ?? tmpdir(), "public-errors-"),
  );
  const logger = createTestLogger();
  let emit!: (event: AgentStreamEvent) => void;
  let model: string | null = "original";
  let starts = 0;
  let armed = false;
  let failedProjection = false;
  let failRestoration = false;
  const requests: unknown[] = [];
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  const provider: AgentSession = {
    id: "controlled-native-session",
    provider: "codex",
    capabilities,
    run: async () => ({ sessionId: "controlled-native-session", finalText: "", timeline: [] }),
    startTurn: async (prompt, options) => {
      requests.push({ prompt, options, model });
      return { turnId: `native-${++starts}` };
    },
    startRecoveryTurn: async (prompt, options, context) => {
      context.assertCurrent();
      const turn = await provider.startTurn(prompt, options);
      context.signal.throwIfAborted();
      context.assertCurrent();
      context.submitted(turn.turnId);
      return { ...turn, nativeReplyId: `controlled-${turn.turnId}` };
    },
    setModel: async (value) => {
      if (value === "original" && failRestoration) throw new Error(diagnostic.restoration);
      model = value;
    },
    subscribe: (handler) => {
      emit = handler;
      return () => {};
    },
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: provider.id, model }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    setThinkingOption: async () => {},
    setFeature: async () => {},
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt: async () => {
      emit({
        type: "turn_canceled",
        provider: "codex",
        turnId: `native-${starts}`,
        reason: "controlled interruption",
      });
    },
    close: async () => {},
  };
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => true,
    createSession: async () => provider,
    resumeSession: async () => provider,
    fetchCatalog: async () => ({
      models: ["original", "alternate"].map((id) => ({ provider: "codex", id, label: id })),
      modes: [],
    }),
  };
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const apply = storage.applySnapshot.bind(storage);
  storage.applySnapshot = async (snapshot, options) => {
    if (
      armed &&
      fault === "projection" &&
      snapshot.config.model === "alternate" &&
      !failedProjection
    ) {
      failedProjection = true;
      throw new Error(diagnostic.projection);
    }
    await apply(snapshot, options);
  };
  const disk = () => readFileSync(join(home, "runtime", "confirmed-recovery.json"), "utf8");
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    paseoHome: home,
    registry: storage,
    paseoToolsEnabled: false,
    agentStreamCoalesceWindowMs: 0,
    confirmedRecovery: {
      io: {
        ...recoveryFileIO,
        directorySync: (path) => {
          recoveryFileIO.directorySync(path);
          if (
            armed &&
            fault === "receipt" &&
            JSON.parse(disk()).operations.some(
              (row: { status: string }) => row.status === "accepted",
            )
          )
            throw new Error(diagnostic.receipt);
        },
      },
    },
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original" },
    undefined,
    { workspaceId: "controlled-public-errors" },
  );
  const original = manager.streamAgent(agent.id, privateInput, {
    invocationAttribution: { userId: "PRIVATE-actor", chatId: "PRIVATE-resource" },
  });
  await original.next();
  emit({
    type: "timeline",
    provider: "codex",
    turnId: "native-1",
    providerWait: { subtype: "capacity", code: "serverOverloaded" },
    item: { type: "error", message: "native capacity" },
  });
  const kind = fault === "restoration" ? "once" : "fixed";
  const action = (await manager.listAgentRecoveryActions(agent.id)).find(
    (row) => row.kind === kind && row.modelId === "alternate",
  )!;
  expect(action).toBeDefined();
  const source = {};
  const wire: SessionOutboundMessage[] = [];
  const broadcasts: SessionOutboundMessage[] = [];
  let receive = (_data: unknown) => {};
  let dropConfirmation = false;
  const session = new Session({
    clientId: "PRIVATE-authenticated-actor",
    paseoHome: home,
    scopes: ["*"],
    logger,
    agentManager: manager,
    agentStorage: storage,
    onMessage: (message) => broadcasts.push(message),
    onMessageToSource: (_source, message) => {
      const frame = JSON.parse(JSON.stringify(message)) as SessionOutboundMessage;
      if (!frame.type.startsWith("agent.recovery.") && frame.type !== "rpc_error") return;
      wire.push(frame);
      if (dropConfirmation && frame.type === "agent.recovery.confirm.response") return;
      receive(JSON.stringify({ type: "session", message: frame }));
    },
    downloadTokenStore: createStub<SessionOptions["downloadTokenStore"]>({}),
    pushNotifications: createStub<SessionOptions["pushNotifications"]>({}),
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
    scheduleService: createStub<SessionOptions["scheduleService"]>({}),
    checkoutDiffManager: createStub<SessionOptions["checkoutDiffManager"]>({}),
    workspaceGitService: createStub<SessionOptions["workspaceGitService"]>({}),
    workspaceAutoName: createStub<SessionOptions["workspaceAutoName"]>({}),
    providerUsageService: createStub<SessionOptions["providerUsageService"]>({}),
    daemonConfigStore: createStub<SessionOptions["daemonConfigStore"]>({
      get: () => ({ mcp: { injectIntoAgents: false }, providers: {} }),
      onChange: () => () => {},
    }),
    providerSnapshotManager: createStub<SessionOptions["providerSnapshotManager"]>({
      on: () => {},
      off: () => {},
    }),
    stt: null,
    tts: null,
    terminalManager: null,
  });
  const clients: DaemonClient[] = [];
  async function connect() {
    session.updateClientCapabilities({}, source);
    let open!: () => void;
    const transport: DaemonTransport = {
      send: (data) => {
        if (typeof data !== "string") return;
        const frame = JSON.parse(data);
        if (frame.type === "ping") receive(JSON.stringify({ type: "pong" }));
        if (frame.type === "session")
          void session.handleMessage(frame.message as SessionInboundMessage, source);
      },
      close: () => {},
      onMessage: (handler) => {
        receive = (data) => handler(data, false);
        return () => {};
      },
      onOpen: (handler) => {
        open = handler;
        return () => {};
      },
      onClose: () => () => {},
      onError: () => () => {},
    };
    const connected = new DaemonClient({
      url: "ws://controlled-local-wire",
      clientId: "PRIVATE-authenticated-actor",
      reconnect: { enabled: false },
      transportFactory: () => transport,
    });
    clients.push(connected);
    const ready = connected.connect();
    open();
    receive(
      JSON.stringify({
        type: "session",
        message: {
          type: "status",
          payload: {
            status: "server_info",
            serverId: "controlled",
            hostname: null,
            version: null,
            features: { confirmedRecovery: true },
          },
        },
      }),
    );
    await ready;
    return connected;
  }
  connection.connect.mockImplementation(connect);
  const outputs: string[] = [];
  const cli = async (operation: string) => {
    const out = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    try {
      const program = new Command().addCommand(createAgentCommand()).exitOverride();
      const args = ["node", "paseo", "agent", "recovery", operation, agent.id];
      if (operation !== "list") args.push(action.actionId);
      if (operation === "wait") args.push("--timeout-ms", "0");
      await program.parseAsync([...args, "--json"]);
      const raw = out.mock.calls.map(([value]) => String(value)).join("");
      outputs.push(raw);
      return JSON.parse(raw);
    } finally {
      out.mockRestore();
    }
  };
  return {
    home,
    agent,
    action,
    manager,
    cli,
    disk,
    wire,
    outputs,
    requests,
    broadcasts,
    starts: () => starts,
    arm: () => {
      armed = true;
    },
    failRestore: async () => {
      failRestoration = true;
      emit({ type: "turn_completed", provider: "codex", turnId: "native-2" });
      await vi.waitFor(() =>
        expect(manager.getAgentRecoveryRestoration(agent.id, action.actionId)?.status).toBe(
          "failed",
        ),
      );
      await manager.flushForShutdown();
    },
    loseResponse: async () => {
      const connected = await connect();
      dropConfirmation = true;
      try {
        await expect(
          connected.confirmAgentRecoveryAction(agent.id, action.actionId, {
            timeout: 20,
          }),
        ).rejects.toThrow("Timeout");
      } finally {
        dropConfirmation = false;
        await connected.close();
      }
    },
    save: () => {
      if (process.env.RECOVERY_PUBLIC_EVIDENCE)
        writeFileSync(
          join(home, "public-proof.json"),
          JSON.stringify(
            {
              fault,
              actionId: action.actionId,
              wire,
              outputs,
              requests,
              disk: JSON.parse(disk()),
              starts,
            },
            null,
            2,
          ),
          { flag: "wx" },
        );
    },
    close: async () => {
      armed = false;
      failRestoration = false;
      await Promise.all(clients.map((connected) => connected.close()));
      await session.cleanup();
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await original.return(undefined);
      if (!process.env.RECOVERY_PUBLIC_EVIDENCE) rmSync(home, { recursive: true, force: true });
    },
  };
}

it.each(["projection", "restoration", "receipt"] as const)(
  "actual Session and registered JSON CLI keep %s diagnostics private without replay",
  async (fault) => {
    const f = await fixture(fault);
    try {
      const offered = await f.cli("list");
      expect(offered.actions).toContainEqual(f.action);
      expect(f.starts()).toBe(1);
      f.arm();
      const confirmation = await f.cli("confirm");
      expect(confirmation).toMatchObject({
        agentId: f.agent.id,
        operationId: f.action.actionId,
        action: {
          actionId: f.action.actionId,
          agentId: f.agent.id,
          nativeTurnId: "native-2",
          status: fault === "receipt" ? "unknown" : "accepted",
          kind: f.action.kind,
          policy: f.action.policy,
        },
      });
      if (fault !== "restoration") expect(confirmation.action.error).toEqual(expect.any(String));
      if (fault !== "receipt") {
        await f.failRestore();
        expect(f.disk()).toContain(diagnostic.restoration);
      }
      if (fault === "projection") expect(f.disk()).toContain(diagnostic.projection);
      await f.loseResponse();
      const beforeReads = f.disk();
      for (const operation of ["get", "wait", "reconcile", "confirm"]) {
        const result = await f.cli(operation);
        expect(result).toMatchObject({
          operationId: f.action.actionId,
          action: {
            actionId: f.action.actionId,
            nativeTurnId: "native-2",
            status: fault === "receipt" ? "unknown" : "accepted",
            policy: f.action.policy,
          },
        });
        if (fault !== "receipt")
          expect(result.restoration).toMatchObject({
            status: "failed",
            error: expect.any(String),
          });
      }
      await f.cli("list");
      expect(f.disk()).toBe(beforeReads);
      expect(f.starts()).toBe(2);
      expect(f.requests).toHaveLength(2);
      expect(f.requests[1]).toMatchObject({
        prompt: privateInput,
        model: "alternate",
        options: { invocationAttribution: { userId: "PRIVATE-actor", chatId: "PRIVATE-resource" } },
      });
      expect(f.manager.getAgent(f.agent.id)?.config.model).toBe(
        fault === "receipt" ? "alternate" : "original",
      );
      f.save();
      expect.soft(JSON.stringify(f.wire), "actual Session wire JSON").not.toContain("PRIVATE");
      expect.soft(f.outputs.join(""), "registered CLI stdout JSON").not.toContain("PRIVATE");
      expect.soft(JSON.stringify(f.wire), "private resource path on wire").not.toContain(f.home);
      expect.soft(f.outputs.join(""), "private resource path in CLI").not.toContain(f.home);
    } finally {
      await f.close();
    }
  },
);
