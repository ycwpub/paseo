import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { AgentTimeline } from "./timeline/index.js";
import { QueuedInputStore } from "./queued-input-store.js";
import type { AgentClient, AgentSession } from "./agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("R3 daemon input acceptance", () => {
  it("durably acknowledges a stable input independently of blocked native startup", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-r3-manager-"));
    const gate = deferred();
    const entered = deferred();
    const capabilities = {
      supportsStreaming: true,
      supportsSessionPersistence: false,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    };
    const session: AgentSession = {
      provider: "codex",
      id: "session",
      capabilities,
      run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
      startTurn: async () => {
        entered.resolve();
        await gate.promise;
        return { turnId: "native-r3-1" };
      },
      startRecoveryTurn: async (prompt, options, context) => {
        const result = await session.startTurn(prompt, options);
        context.assertCurrent();
        context.submitted(result.turnId);
        return { ...result, nativeReplyId: "native-r3-reply" };
      },
      subscribe: () => () => {},
      streamHistory: async function* () {},
      getRuntimeInfo: async () => ({ provider: "codex", sessionId: "session" }),
      getAvailableModes: async () => [],
      getCurrentMode: async () => null,
      setMode: async () => {},
      getPendingPermissions: () => [],
      respondToPermission: async () => {},
      describePersistence: () => null,
      interrupt: async () => {},
      close: async () => {},
    };
    const client: AgentClient = {
      provider: "codex",
      capabilities,
      isAvailable: async () => true,
      createSession: async () => session,
      resumeSession: async () => session,
      fetchCatalog: async () => ({ models: [], modes: [] }),
    };
    const logger = createTestLogger();
    const storage = new AgentStorage(join(home, "agents"), logger);
    await storage.initialize();
    const manager = new AgentManager({
      clients: { codex: client },
      logger,
      paseoHome: home,
      registry: storage,
    });
    try {
      const agent = await manager.createAgent({ provider: "codex", cwd: home }, undefined, {
        workspaceId: "r3-test",
      });
      // The optional public seam lets the unchanged Manager exhibit missing durable acceptance.
      const queue = manager as AgentManager & {
        enqueueAgentInput?: (
          agentId: string,
          input: {
            inputId: string;
            prompt: string;
            resources: { selectedMcpServerIds: string[]; selectedSkillIds: string[] };
          },
          context: { actor: { clientId: string; sessionId: string }; assertAuthorized: () => void },
        ) => Promise<unknown>;
      };
      const receipt = await queue.enqueueAgentInput?.(
        agent.id,
        {
          inputId: "stable-r3-1",
          prompt: "frozen user input",
          resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
        },
        {
          actor: { clientId: "trusted-client", sessionId: "trusted-session" },
          assertAuthorized: () => {},
        },
      );
      expect(
        receipt,
        "Enqueue must ACK durable acceptance before native startup resolves",
      ).toMatchObject({
        inputId: "stable-r3-1",
        agentId: agent.id,
        revision: 1,
        status: "queued",
      });
      const disk = JSON.parse(
        readFileSync(join(home, "runtime", "queued-inputs", "state.json"), "utf8"),
      );
      expect(disk.records[0]).toMatchObject({
        inputId: "stable-r3-1",
        prompt: "frozen user input",
      });
    } finally {
      gate.resolve();
      manager.prepareForShutdown();
      for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      rmSync(home, { recursive: true, force: true });
    }
  });
});

const capabilities = {
  supportsStreaming: true,
  supportsSessionPersistence: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: true,
  supportsToolInvocations: true,
};

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  const session: AgentSession = {
    provider: "codex",
    id: "session",
    capabilities,
    run: async () => ({ sessionId: "session", finalText: "", timeline: [] }),
    startTurn: async () => ({ turnId: "native-1" }),
    startRecoveryTurn: async (prompt, options, context) => {
      const result = await session.startTurn!(prompt, options);
      context.assertCurrent();
      context.submitted(result.turnId);
      return { ...result, nativeReplyId: "native-reply" };
    },
    subscribe: () => () => {},
    streamHistory: async function* () {},
    getRuntimeInfo: async () => ({ provider: "codex", sessionId: "session" }),
    getAvailableModes: async () => [],
    getCurrentMode: async () => null,
    setMode: async () => {},
    getPendingPermissions: () => [],
    respondToPermission: async () => {},
    describePersistence: () => null,
    interrupt: async () => {},
    close: async () => {},
    ...overrides,
  };
  return session;
}

async function setupManager(sessionOverrides: Partial<AgentSession> = {}) {
  const home = mkdtempSync(join(tmpdir(), "paseo-r3-drain-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const session = makeSession(sessionOverrides);
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => true,
    createSession: async () => session,
    resumeSession: async () => session,
    fetchCatalog: async () => ({ models: [], modes: [] }),
  };
  const timeline = new AgentTimeline();
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    paseoHome: home,
    registry: storage,
    timeline,
  });
  const agent = await manager.createAgent({ provider: "codex", cwd: home }, undefined, {
    workspaceId: "r3-drain",
  });
  const shutdown = async () => {
    manager.prepareForShutdown();
    for (const entry of manager.listAgents()) {
      await manager.closeAgent(entry.id).catch(() => {});
    }
    await manager.flushForShutdown();
    rmSync(home, { recursive: true, force: true });
  };
  return { manager, agent, home, timeline, shutdown };
}

function enqueueRequest(inputId: string) {
  return {
    inputId,
    prompt: "queued prompt",
    resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
  };
}

const enqueueContext = {
  actor: { clientId: "trusted-client", sessionId: "trusted-session" },
  assertAuthorized: () => {},
};

describe("R3 daemon queued input drain wiring", () => {
  it("reconciles exact accepted timeline IDs without confusing equal text or rejected submissions", async () => {
    const { manager, agent, home, timeline, shutdown } = await setupManager();
    try {
      vi.spyOn(manager, "drainQueuedInputs").mockResolvedValue(undefined);
      for (const id of ["unproven", "rejected", "proven"]) {
        await manager.enqueueAgentInput(agent.id, enqueueRequest(id), enqueueContext);
      }
      const queue = new QueuedInputStore(join(home, "runtime", "queued-inputs"));
      const owner = (await queue.acquireWorker(agent.id))!;
      for (const id of ["unproven", "rejected", "proven"]) {
        const record = (await queue.get(agent.id, id))!;
        const intent = await queue.beginDelivery(owner, id, record.revision, "runtime");
        await queue.finishDelivery(owner, id, intent.revision, "unknown");
      }
      await queue.releaseWorker(owner);
      for (const id of ["different-id", "rejected", "proven"]) {
        await timeline.ingest(
          { agentId: agent.id },
          {
            item: { type: "user_message", text: "queued prompt", clientMessageId: id },
            turnId: `turn-${id}`,
            ...(id === "rejected" ? { rejected: true } : {}),
          },
        );
      }
      expect((await manager.reconcileQueuedInput(agent.id, "unproven"))!.status).toBe("unknown");
      expect((await manager.reconcileQueuedInput(agent.id, "rejected"))!.status).toBe("unknown");
      expect(await manager.reconcileQueuedInput(agent.id, "proven")).toMatchObject({
        status: "delivered",
        nativeTurnId: "turn-proven",
      });
    } finally {
      await shutdown();
    }
  });

  it("triggers drain after enqueue when the agent is idle", async () => {
    const { manager, agent, shutdown } = await setupManager();
    try {
      const drainSpy = vi.spyOn(manager, "drainQueuedInputs").mockResolvedValue(undefined);
      await manager.enqueueAgentInput(agent.id, enqueueRequest("idle-1"), enqueueContext);
      expect(drainSpy).toHaveBeenCalledTimes(1);
      expect(drainSpy).toHaveBeenCalledWith(agent.id);
    } finally {
      await shutdown();
    }
  });

  it("does not trigger drain after enqueue when the agent has an active run", async () => {
    const { manager, agent, shutdown } = await setupManager();
    try {
      const stream = manager.streamAgent(agent.id, "occupy");
      const first = await stream.next();
      expect(first.value?.type).toBe("turn_started");
      const drainSpy = vi.spyOn(manager, "drainQueuedInputs").mockResolvedValue(undefined);
      await manager.enqueueAgentInput(agent.id, enqueueRequest("busy-1"), enqueueContext);
      expect(drainSpy).not.toHaveBeenCalled();
      await stream.return(undefined);
    } finally {
      await shutdown();
    }
  });

  it("re-enters drain once the foreground run settles via the settledPromise hook", async () => {
    const { manager, agent, shutdown } = await setupManager();
    try {
      const stream = manager.streamAgent(agent.id, "run");
      const first = await stream.next();
      expect(first.value?.type).toBe("turn_started");
      const drainSpy = vi.spyOn(manager, "drainQueuedInputs").mockResolvedValue(undefined);
      await manager.cancelAgentRun(agent.id);
      await stream.return(undefined);
      await vi.waitFor(() => {
        expect(drainSpy).toHaveBeenCalledWith(agent.id);
      });
    } finally {
      await shutdown();
    }
  });

  it("keeps proven unsent busy delivery queued until the current run settles", async () => {
    const { manager, agent, shutdown } = await setupManager();
    try {
      // Prime the empty selection so delivering it does not trigger a session
      // reload (which would otherwise cancel the active run before the busy
      // admission check runs).
      await manager.applySessionResourceSelection(agent.id, {
        selectedMcpServerIds: [],
        selectedSkillIds: [],
      });
      const stream = manager.streamAgent(agent.id, "occupy");
      const first = await stream.next();
      expect(first.value?.type).toBe("turn_started");
      await manager.enqueueAgentInput(agent.id, enqueueRequest("busy-deliver"), enqueueContext);
      await manager.drainQueuedInputs(agent.id);
      expect((await manager.getQueuedInput(agent.id, "busy-deliver"))!.status).toBe("queued");
      await stream.return(undefined);
    } finally {
      await shutdown();
    }
  });

  it("defers without polluting resource selection when the agent is busy", async () => {
    const { manager, agent, shutdown } = await setupManager();
    try {
      const applySpy = vi.spyOn(manager, "applySessionResourceSelection");
      const stream = manager.streamAgent(agent.id, "occupy");
      const first = await stream.next();
      expect(first.value?.type).toBe("turn_started");
      applySpy.mockClear();
      await manager.enqueueAgentInput(agent.id, enqueueRequest("busy-no-pollute"), enqueueContext);
      await manager.drainQueuedInputs(agent.id);
      expect((await manager.getQueuedInput(agent.id, "busy-no-pollute"))!.status).toBe("queued");
      expect(applySpy).not.toHaveBeenCalled();
      await stream.return(undefined);
    } finally {
      await shutdown();
    }
  });
});
