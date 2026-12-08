import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentManager, type AgentManagerEvent, type ManagedAgent } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { ensureAgentLoaded } from "../agent/agent-loading.js";
import type {
  AgentClient,
  AgentSessionConfig,
  AgentStreamEvent,
} from "../agent/agent-sdk-types.js";
import { CodexAppServerAgentSession } from "../agent/providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "../agent/providers/codex/test-utils/fake-app-server.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createAgentInvocationAccounting } from "./agent-invocation-accounting.js";
import type { NativeUsageSample } from "./native-usage-sample.js";

const input = "Immutable original input\n preserve spaces  ";
const options = {
  outputSchema: { type: "object", properties: { answer: { type: "string" } } },
  invocationAttribution: { botId: "bot", userId: "user", chatId: "chat", threadId: "actor-thread" },
};
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function nativeSample(turnId: string, nativeSessionId: string, value: number): NativeUsageSample {
  return {
    turnId,
    nativeSessionId,
    observations: [
      {
        source: "controlled.native",
        field: "inputTokens",
        value,
        sequence: value,
        basis: "invocation-cumulative",
        scopeId: turnId,
        generation: { id: nativeSessionId, ordinal: 1 },
        coverage: "complete",
      },
    ],
  };
}
async function fixture() {
  const home = mkdtempSync(join(process.env.METADATA_EVIDENCE ?? tmpdir(), "paseo-metadata-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(home, "agents"), logger);
  await storage.initialize();
  const usage = createAgentInvocationAccounting(home, logger);
  const requests: Array<Record<string, unknown>> = [];
  const sessions: Array<{
    session: CodexAppServerAgentSession;
    server: ReturnType<typeof createFakeCodexAppServer>;
  }> = [];
  let manager: AgentManager;
  const makeSession = (config: Partial<AgentSessionConfig> = {}) => {
    const ordinal = sessions.length + 1;
    const threadId = `accepted-session-${ordinal}`;
    const server = createFakeCodexAppServer({
      "thread/start": () => ({ thread: { id: threadId } }),
      "thread/resume": () => ({ thread: { id: threadId, turns: [] } }),
      "model/list": () => ({
        data: [{ id: "default-model", isDefault: true, defaultReasoningEffort: "medium" }],
      }),
      "turn/start": (params) => {
        const admitted = JSON.parse(readFileSync(join(home, "usage", "invocations.json"), "utf8"));
        expect(admitted.rows.at(-1)?.status).toBe("started");
        requests.push(structuredClone(params) as Record<string, unknown>);
        return { turn: { id: `native-${ordinal}-${requests.length}` } };
      },
      "turn/interrupt": (params) => {
        const p = params as { threadId: string; turnId: string };
        server.child.stdout.write(
          JSON.stringify({
            method: "turn/completed",
            params: {
              threadId: p.threadId,
              turn: { id: p.turnId, status: "interrupted", error: null },
            },
          }) + "\n",
        );
        return {};
      },
    });
    const session = new CodexAppServerAgentSession(
      {
        provider: "codex",
        cwd: home,
        modeId: "auto",
        model: "original",
        ...config,
        thinkingOptionId: "high",
      },
      null,
      logger,
      async () => server.child,
    );
    sessions.push({ session, server });
    return session;
  };
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: true,
    supportsDynamicModes: true,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => true,
    createSession: async (config) => makeSession(config),
    resumeSession: async (_handle, config) => makeSession(config),
    fetchCatalog: async () => ({
      models: ["original", "alt", "default-model"].map((id) => ({
        provider: "codex",
        id,
        label: id,
      })),
      modes: [],
    }),
  };
  const createManager = () =>
    new AgentManager({
      clients: { codex: client },
      logger,
      paseoHome: home,
      registry: storage,
      invocationAccounting: usage.accounting,
      runLiveness: { enabled: true },
    });
  manager = createManager();
  usage.attach(manager);
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original", thinkingOptionId: "high" },
    undefined,
    { workspaceId: "metadata-workspace" },
  );
  const streams: AsyncGenerator<AgentStreamEvent>[] = [];
  const frame = (method: string, params: unknown) =>
    sessions.at(-1)!.server.child.stdout.write(JSON.stringify({ method, params }) + "\n");
  const start = async (prompt = input) => {
    const stream = manager.streamAgent(agent.id, prompt, options);
    streams.push(stream);
    const result = await stream.next();
    expect(result.value).toMatchObject({ type: "turn_started" });
    return result.value && "turnId" in result.value ? result.value.turnId! : "";
  };
  const complete = async () => {
    frame("turn/completed", {
      threadId: sessions.at(-1)!.session.id,
      turn: {
        id: `native-${sessions.length}-${requests.length}`,
        status: "completed",
        error: null,
      },
    });
    await vi.waitFor(() => expect(manager.getAgent(agent.id)?.activeTurnId).toBeNull());
  };
  return {
    home,
    usage,
    requests,
    sessions,
    agent,
    start,
    complete,
    manager: () => manager,
    frame,
    disk: () => JSON.parse(readFileSync(join(home, "usage", "invocations.json"), "utf8")),
    reload: async () => {
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      manager = createManager();
      usage.attach(manager);
      await ensureAgentLoaded(agent.id, { agentManager: manager, agentStorage: storage, logger });
    },
    close: async () => {
      manager.prepareForShutdown();
      if (manager.getAgent(agent.id)) await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      for (const stream of streams) await stream.return(undefined);
      await usage.stop();
      for (const { server } of sessions) server.assertNoErrors();
      if (!process.env.METADATA_EVIDENCE) rmSync(home, { recursive: true, force: true });
    },
  };
}

describe("submission-owned invocation metadata", () => {
  it.each(["once", "fixed"] as const)(
    "freezes the actual %s recovery model without rewriting policy",
    async (kind) => {
      const f = await fixture();
      try {
        await f.start();
        f.frame("turn/started", {
          threadId: f.sessions[0]!.session.id,
          turn: { id: "native-1-1" },
        });
        f.frame("error", {
          threadId: f.sessions[0]!.session.id,
          turnId: "native-1-1",
          willRetry: true,
          error: {
            message: "native capacity",
            codexErrorInfo: "serverOverloaded",
            additionalDetails: null,
          },
        });
        await vi.waitFor(() =>
          expect(f.manager().getAgent(f.agent.id)?.providerWait?.subtype).toBe("capacity"),
        );
        const action = (await f.manager().listAgentRecoveryActions(f.agent.id)).find(
          (row) => row.kind === kind && row.modelId === "alt",
        );
        expect(action).toBeDefined();
        const receipt = await f.manager().confirmAgentRecoveryAction(f.agent.id, action!.actionId);
        expect(receipt).not.toBeNull();
        if (!receipt) throw new Error("Expected an accepted recovery receipt");
        expect(receipt.status).toBe("accepted");
        expect(f.requests).toHaveLength(2);
        expect(f.requests[1]).toMatchObject({
          model: "alt",
          effort: "high",
          input: [{ type: "text", text: input, text_elements: [] }],
          outputSchema: options.outputSchema,
        });
        expect(f.manager().getAgent(f.agent.id)?.config.model).toBe(
          kind === "once" ? "original" : "alt",
        );
        await f.complete();
        await f.usage.stop();
        expect(f.disk().rows[1].model).toBe("alt");
        expect(f.disk().rows[1]).toMatchObject({
          model: "alt",
          sessionId: "accepted-session-1",
          turnId: receipt.nativeTurnId,
          botId: "bot",
          userId: "user",
          chatId: "chat",
          threadId: "actor-thread",
        });
        expect(f.disk().rows[0].model).toBe("original");
      } finally {
        await f.close();
      }
    },
  );

  it("freezes a resolved ordinary default even when live metadata remains null", async () => {
    const f = await fixture();
    try {
      await f.start();
      await f.complete();
      await f.manager().setAgentModel(f.agent.id, null);
      const turnId = await f.start("ordinary restored input");
      expect(f.requests[1]?.model).toBe("default-model");
      expect(f.sessions[0]!.session.describePersistence()?.metadata.model).toBeNull();
      await f.sessions[0]!.session.setModel("unrelated-later-model");
      await f.complete();
      await f.usage.stop();
      expect(f.disk().rows[1].model).toBe("default-model");
      expect(f.disk().rows[1]).toMatchObject({ model: "default-model", turnId });
      expect(f.disk().rows[0].model).toBe("original");
      expect(f.manager().getAgent(f.agent.id)?.config.model).toBeUndefined();
    } finally {
      await f.close();
    }
  });

  it("owns the reloaded accepted native session despite nonempty old admission and repeated canonical turn", async () => {
    const f = await fixture();
    try {
      const first = await f.start();
      await f.complete();
      await f.reload();
      expect(f.manager().getAgent(f.agent.id)?.persistence?.sessionId).toBe("accepted-session-1");
      const next = await f.start("new reload input");
      expect(next).toBe(first);
      expect(f.requests[1]?.threadId).toBe("accepted-session-2");
      await f.complete();
      await f.usage.stop();
      const rows = f.disk().rows;
      expect(rows[1].sessionId).toBe("accepted-session-2");
      expect(rows[1]).toMatchObject({
        model: "original",
        sessionId: "accepted-session-2",
        turnId: next,
        agentId: f.agent.id,
        botId: "bot",
        userId: "user",
        chatId: "chat",
        threadId: "actor-thread",
      });
      expect(rows[0].sessionId).toBe("accepted-session-1");
      expect(rows[0].invocationId).not.toBe(rows[1].invocationId);
      expect(f.requests).toHaveLength(2);
    } finally {
      await f.close();
    }
  });

  it("keeps queued thread proof ahead of stale nonempty persistence and staged terminal samples", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-metadata-queued-"));
    const usage = createAgentInvocationAccounting(home, createTestLogger());
    const agent = { id: "a", provider: "codex", persistence: { sessionId: "old" } } as ManagedAgent;
    let emit!: (message: AgentManagerEvent) => void;
    usage.attach({
      getAgent: () => agent,
      subscribe: (listener) => {
        emit = listener;
        return () => {};
      },
    });
    const event = (value: AgentStreamEvent) =>
      emit({ type: "agent_stream", agentId: agent.id, event: value });
    try {
      await usage.accounting.beforeStart(agent, "queued");
      event({ type: "thread_started", provider: "codex", sessionId: "queued-new" });
      event({
        type: "usage_updated",
        provider: "codex",
        turnId: "turn",
        usage: {},
        accountingSample: nativeSample("turn", "queued-new", 5),
      });
      event({
        type: "turn_completed",
        provider: "codex",
        turnId: "turn",
        accountingSample: nativeSample("turn", "queued-new", 7),
      });
      await usage.accounting.afterStart(agent, "queued", "turn");
      await usage.stop();
      expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
        sessionId: "queued-new",
        turnId: "turn",
        usage: { inputTokens: 7 },
        status: "completed",
      });
    } finally {
      await usage.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects obsolete afterStart rather than borrowing the successor invocation session", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-metadata-obsolete-"));
    const usage = createAgentInvocationAccounting(home, createTestLogger());
    const agent = { id: "a", provider: "codex", persistence: { sessionId: "old" } } as ManagedAgent;
    try {
      await usage.accounting.beforeStart(agent, "old-call");
      await usage.accounting.beforeStart(agent, "successor");
      agent.persistence!.sessionId = "foreign-later";
      await usage.accounting.afterStart(agent, "old-call", "repeated-turn");
      expect((await usage.ledger.snapshot()).rows[0]?.turnId).toBeUndefined();
    } finally {
      await usage.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.each(["queued-during-write", "legacy-late-thread"] as const)(
    "preserves authoritative %s session and samples over stale admission",
    async (timing) => {
      const home = mkdtempSync(join(tmpdir(), "paseo-metadata-session-race-"));
      const usage = createAgentInvocationAccounting(home, createTestLogger());
      const agent = {
        id: "a",
        provider: "codex",
        persistence: { sessionId: "old" },
      } as ManagedAgent;
      let emit!: (message: AgentManagerEvent) => void;
      usage.attach({
        getAgent: () => agent,
        subscribe: (listener) => {
          emit = listener;
          return () => {};
        },
      });
      const event = (value: AgentStreamEvent) =>
        emit({ type: "agent_stream", agentId: agent.id, event: value });
      const gate = deferred();
      const update = usage.ledger.update.bind(usage.ledger);
      try {
        await usage.accounting.beforeStart(agent, "call");
        vi.spyOn(usage.ledger, "update").mockImplementationOnce(async (...args) => {
          if (timing === "queued-during-write") await gate.promise;
          await update(...args);
        });
        const associating = usage.accounting.afterStart(agent, "call", "turn");
        if (timing === "legacy-late-thread") await associating;
        event({ type: "thread_started", provider: "codex", sessionId: "accepted-new" });
        event({
          type: "usage_updated",
          provider: "codex",
          turnId: "turn",
          usage: {},
          accountingSample: nativeSample("turn", "accepted-new", 5),
        });
        gate.resolve();
        await associating;
        event({
          type: "turn_completed",
          provider: "codex",
          turnId: "turn",
          accountingSample: nativeSample("turn", "accepted-new", 7),
        });
        await usage.stop();
        expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
          sessionId: "accepted-new",
          turnId: "turn",
          usage: { inputTokens: 7 },
          status: "completed",
        });
      } finally {
        gate.resolve();
        await usage.stop();
        rmSync(home, { recursive: true, force: true });
      }
    },
  );

  it("ignores later foreign thread facts and samples after exact submission association", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-metadata-foreign-"));
    const usage = createAgentInvocationAccounting(home, createTestLogger());
    const agent = { id: "a", provider: "codex", persistence: null } as ManagedAgent;
    let emit!: (message: AgentManagerEvent) => void;
    usage.attach({
      getAgent: () => agent,
      subscribe: (listener) => {
        emit = listener;
        return () => {};
      },
    });
    const event = (value: AgentStreamEvent) =>
      emit({ type: "agent_stream", agentId: agent.id, event: value });
    try {
      await usage.accounting.beforeStart(agent, "call");
      await usage.accounting.afterStart(agent, "call", "turn", {
        model: "submitted",
        sessionId: "accepted",
      });
      event({ type: "thread_started", provider: "codex", sessionId: "foreign" });
      event({
        type: "usage_updated",
        provider: "codex",
        turnId: "old-turn",
        usage: {},
        accountingSample: nativeSample("old-turn", "foreign", 999),
      });
      event({
        type: "usage_updated",
        provider: "codex",
        turnId: "turn",
        usage: {},
        accountingSample: nativeSample("turn", "foreign", 99),
      });
      event({
        type: "turn_completed",
        provider: "codex",
        turnId: "turn",
        accountingSample: nativeSample("turn", "accepted", 7),
      });
      event({ type: "thread_started", provider: "codex", sessionId: "later" });
      await usage.stop();
      expect((await usage.ledger.snapshot()).rows[0]).toMatchObject({
        model: "submitted",
        sessionId: "accepted",
        turnId: "turn",
        usage: { inputTokens: 7 },
      });
    } finally {
      await usage.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("does not associate a replaced owner across the awaited correlation write", async () => {
    const home = mkdtempSync(join(tmpdir(), "paseo-metadata-owner-"));
    const usage = createAgentInvocationAccounting(home, createTestLogger());
    const agent = { id: "a", provider: "codex", persistence: null } as ManagedAgent;
    let owner = agent;
    let emit!: (message: AgentManagerEvent) => void;
    usage.attach({
      getAgent: () => owner,
      subscribe: (listener) => {
        emit = listener;
        return () => {};
      },
    });
    const gate = deferred();
    const update = usage.ledger.update.bind(usage.ledger);
    try {
      await usage.accounting.beforeStart(agent, "call");
      vi.spyOn(usage.ledger, "update").mockImplementationOnce(async (...args) => {
        await gate.promise;
        await update(...args);
      });
      const associating = usage.accounting.afterStart(agent, "call", "turn");
      owner = { ...agent, persistence: { provider: "codex", sessionId: "foreign" } };
      gate.resolve();
      await associating;
      emit({
        type: "agent_stream",
        agentId: agent.id,
        event: {
          type: "turn_completed",
          provider: "codex",
          turnId: "turn",
          accountingSample: nativeSample("turn", "foreign", 99),
        },
      });
      await usage.stop();
      expect((await usage.ledger.snapshot()).rows[0]?.usage).toBeUndefined();
    } finally {
      gate.resolve();
      await usage.stop();
      rmSync(home, { recursive: true, force: true });
    }
  });

  it.each([
    "legacy-late-conflict",
    "submitted-during-write-conflict",
    "queued-before-association-conflict",
    "queued-during-write-conflict",
  ] as const)("latches first authoritative session through %s", async (timing) => {
    const home = mkdtempSync(
      join(process.env.METADATA_EVIDENCE ?? tmpdir(), "paseo-metadata-first-proof-"),
    );
    const usage = createAgentInvocationAccounting(home, createTestLogger());
    const agent = {
      id: "a",
      provider: "codex",
      config: { model: "admitted-model" },
      persistence: { sessionId: "old" },
    } as ManagedAgent;
    let emit!: (message: AgentManagerEvent) => void;
    usage.attach({
      getAgent: () => agent,
      subscribe: (listener) => {
        emit = listener;
        return () => {};
      },
    });
    const event = (value: AgentStreamEvent) =>
      emit({ type: "agent_stream", agentId: agent.id, event: value });
    const thread = (sessionId: string) =>
      event({ type: "thread_started", provider: "codex", sessionId });
    const sample = (sessionId: string, value: number) =>
      event({
        type: "usage_updated",
        provider: "codex",
        turnId: "same-canonical-turn",
        usage: {},
        accountingSample: nativeSample("same-canonical-turn", sessionId, value),
      });
    const gate = deferred();
    let associating: Promise<void> | undefined;
    const update = usage.ledger.update.bind(usage.ledger);
    try {
      await usage.accounting.beforeStart(agent, "same-invocation", options);
      if (timing === "queued-before-association-conflict") {
        thread("accepted-new");
        thread("foreign");
      }
      vi.spyOn(usage.ledger, "update").mockImplementationOnce(async (...args) => {
        await gate.promise;
        await update(...args);
      });
      associating = usage.accounting.afterStart(
        agent,
        "same-invocation",
        "same-canonical-turn",
        timing === "submitted-during-write-conflict"
          ? { model: "submitted-model", sessionId: "accepted-new" }
          : undefined,
      );
      if (timing === "legacy-late-conflict") {
        gate.resolve();
        await associating;
      }
      if (timing !== "queued-before-association-conflict") {
        if (timing !== "submitted-during-write-conflict") thread("accepted-new");
        thread("foreign");
      }
      sample("foreign", 99);
      sample("accepted-new", 5);
      gate.resolve();
      await associating;
      event({
        type: "turn_completed",
        provider: "codex",
        turnId: "same-canonical-turn",
        accountingSample: nativeSample("same-canonical-turn", "accepted-new", 7),
      });
      await usage.stop();
      const physical = JSON.parse(readFileSync(join(home, "usage", "invocations.json"), "utf8"));
      expect(physical.rows).toHaveLength(1);
      expect(physical.rows[0]).toMatchObject({
        invocationId: "same-invocation",
        agentId: "a",
        sessionId: "accepted-new",
        turnId: "same-canonical-turn",
        model: timing === "submitted-during-write-conflict" ? "submitted-model" : "admitted-model",
        botId: "bot",
        userId: "user",
        chatId: "chat",
        threadId: "actor-thread",
        usage: { inputTokens: 7 },
        status: "completed",
      });
      expect(physical.rows[0].usage.totalCostUsd).toBeUndefined();
    } finally {
      gate.resolve();
      await associating;
      await usage.stop();
      if (!process.env.METADATA_EVIDENCE) rmSync(home, { recursive: true, force: true });
    }
  });
});
