import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { AgentManager, type AgentManagerOptions } from "./agent-manager.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { defaultTurnGitChangeCapture } from "./turn-git-change-snapshot.js";
import type { InvocationAccounting } from "../usage/agent-invocation-accounting.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

async function setup(extra: Partial<AgentManagerOptions> = {}) {
  const directory = mkdtempSync(join(tmpdir(), "paseo-r1-"));
  const start = deferred<{ turnId: string }>();
  let emit!: (event: AgentStreamEvent) => void;
  let tick!: () => void;
  let now = 1000;
  const clearInterval = vi.fn();
  const setInterval = vi.fn((callback: () => void) => {
    tick = callback;
    return 1;
  });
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
    startTurn: vi.fn(() => start.promise),
    subscribe: (callback) => {
      emit = callback;
      return () => {};
    },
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
  const manager = new AgentManager({
    clients: { codex: client },
    logger: createTestLogger(),
    runLiveness: {
      enabled: true,
      inactivityMs: 1000,
      checkIntervalMs: 100,
      now: () => now,
      timers: { setInterval, clearInterval },
    },
    ...extra,
  } as AgentManagerOptions);
  const agent = await manager.createAgent({ provider: "codex", cwd: directory }, undefined, {});
  const reminders: unknown[] = [];
  const unsubscribe = manager.subscribe((event) => {
    if ((event as { type: string }).type === "run_liveness_reminder") reminders.push(event);
  });
  return {
    manager,
    agent,
    session,
    start,
    emit: (event: AgentStreamEvent) => emit(event),
    clock: (value: number) => (now = value),
    tick: () => tick(),
    state: () => manager.getAgent(agent.id)!,
    reminders,
    setInterval,
    clearInterval,
    close: async () => {
      manager.prepareForShutdown();
      start.resolve({ turnId: "turn" });
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      unsubscribe();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

describe("R1 actual manager run observations", () => {
  it("projects preparation, admission and startup with distinct since values", async () => {
    const preparation = deferred<{ repositories: [] }>();
    const admission = deferred<void>();
    const accounting: InvocationAccounting = {
      beforeStart: vi.fn(() => admission.promise),
      afterStart: async () => {},
      failed: async () => {},
    };
    const f = await setup({
      invocationAccounting: accounting,
      turnGitChangeCapture: {
        ...defaultTurnGitChangeCapture,
        captureBaseline: () => preparation.promise,
      },
    });
    try {
      const stream = f.manager.streamAgent(f.agent.id, "hello");
      const accepted = stream.next();
      void accepted.catch(() => {});
      expect(f.state().waitState).toMatchObject({
        reason: "provider",
        subtype: "preparation",
        since: new Date(1000).toISOString(),
      });
      f.clock(1500);
      preparation.resolve({ repositories: [] });
      await vi.waitFor(() => expect(accounting.beforeStart).toHaveBeenCalledOnce());
      expect(f.state().waitState).toMatchObject({
        subtype: "admission",
        since: new Date(1500).toISOString(),
      });
      f.clock(1700);
      admission.resolve();
      await vi.waitFor(() => expect(f.session.startTurn).toHaveBeenCalledOnce());
      expect(f.state().waitState).toMatchObject({
        subtype: "startup",
        since: new Date(1700).toISOString(),
      });
      f.clock(1800);
      await f.manager.setTitle(f.agent.id, "metadata");
      expect(f.state().waitState?.since).toBe(new Date(1700).toISOString());
      const runId = f.state().runLiveness?.runId;
      f.start.resolve({ turnId: "turn" });
      await accepted;
      expect(f.state().runLiveness?.runId).toBe(runId);
      expect(f.state().runLiveness?.turnId).toBe("turn");
      expect(f.state().waitState?.subtype).toBeUndefined();
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      await vi.waitFor(() => expect(f.state().runLiveness).toBeNull());
      await stream.return();
    } finally {
      preparation.resolve({ repositories: [] });
      admission.resolve();
      await f.close();
    }
  });

  it("counts exact owned progress before coalescing, not repeats, foreign turns or metadata", async () => {
    const f = await setup({ agentStreamCoalesceWindowMs: 100_000 });
    try {
      const stream = f.manager.streamAgent(f.agent.id, "hello");
      const accepted = stream.next();
      void accepted.catch(() => {});
      await vi.waitFor(() => expect(f.session.startTurn).toHaveBeenCalledOnce());
      f.start.resolve({ turnId: "turn" });
      await accepted;
      f.clock(1800);
      const content: AgentStreamEvent = {
        type: "timeline",
        provider: "codex",
        turnId: "turn",
        item: { type: "assistant_message", text: "partial" },
      };
      f.emit(content);
      await vi.waitFor(() =>
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1800).toISOString()),
      );
      f.clock(2600);
      f.emit(content);
      f.emit({ ...content, turnId: "foreign", item: { type: "assistant_message", text: "old" } });
      f.emit({
        ...content,
        turnId: undefined,
        item: { type: "assistant_message", text: "missing" },
      });
      f.emit({ type: "turn_started", provider: "codex", turnId: "turn" });
      await f.manager.setTitle(f.agent.id, "new title");
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1800).toISOString());
      f.clock(2800);
      f.tick();
      expect(f.state().runLiveness?.stalled).toBe(true);
      expect(f.reminders).toHaveLength(1);
      f.clock(3000);
      f.emit({ ...content, item: { type: "assistant_message", text: "partial plus" } });
      await vi.waitFor(() => expect(f.state().runLiveness?.stalled).toBe(false));
      f.clock(4000);
      f.tick();
      expect(f.state().runLiveness?.stalled).toBe(true);
      expect(f.reminders).toHaveLength(1);
      expect(f.setInterval).toHaveBeenCalledOnce();
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      await vi.waitFor(() => expect(f.state().runLiveness).toBeNull());
      await stream.return();
    } finally {
      await f.close();
    }
    expect(f.clearInterval).toHaveBeenCalledOnce();
  });

  it.each(["question", "tool"] as const)("suspends reminders for a pending %s", async (kind) => {
    const f = await setup();
    try {
      const stream = f.manager.streamAgent(f.agent.id, "hello");
      const accepted = stream.next();
      void accepted.catch(() => {});
      await vi.waitFor(() => expect(f.session.startTurn).toHaveBeenCalledOnce());
      f.start.resolve({ turnId: "turn" });
      await accepted;
      f.emit({
        type: "permission_requested",
        provider: "codex",
        turnId: "turn",
        request: { id: "request", provider: "codex", kind, name: "Approve" },
      });
      await vi.waitFor(() => expect(f.state().pendingPermissions.size).toBe(1));
      f.clock(4000);
      f.tick();
      expect(f.reminders).toHaveLength(0);
      f.emit({
        type: "permission_resolved",
        provider: "codex",
        turnId: "turn",
        requestId: "request",
        resolution: { behavior: "allow" },
      });
      await vi.waitFor(() => expect(f.state().pendingPermissions.size).toBe(0));
      f.tick();
      expect(f.reminders).toHaveLength(0);
      f.clock(5000);
      f.tick();
      expect(f.reminders).toHaveLength(1);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      await vi.waitFor(() => expect(f.state().runLiveness).toBeNull());
      await stream.return();
    } finally {
      await f.close();
    }
  });

  it("does not resurrect liveness when a canceled startup resolves late", async () => {
    const f = await setup();
    try {
      const first = f.manager.streamAgent(f.agent.id, "hello").next();
      const outcome = first.catch((error: unknown) => error);
      await vi.waitFor(() => expect(f.session.startTurn).toHaveBeenCalledOnce());
      const cancel = f.manager.cancelAgentRun(f.agent.id);
      await vi.waitFor(() => expect(f.state().waitState).toBeNull());
      f.start.resolve({ turnId: "turn" });
      expect(await outcome).toBeInstanceOf(Error);
      await cancel;
      await f.manager.setTitle(f.agent.id, "after cancellation");
      expect(f.state().runLiveness).toBeNull();
      f.clock(100_000);
      f.tick();
      expect(f.reminders).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
  it("late interrupt acknowledgement cannot clear a successor run", async () => {
    const f = await setup();
    const interrupt = deferred<void>();
    try {
      f.session.interrupt = () => interrupt.promise;
      const first = f.manager.streamAgent(f.agent.id, "A");
      const accepted = first.next();
      await vi.waitFor(() => expect(f.session.startTurn).toHaveBeenCalledOnce());
      f.start.resolve({ turnId: "turn" });
      await accepted;
      const canceled = f.manager.cancelAgentRun(f.agent.id);
      f.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      await vi.waitFor(() => expect(f.state().runLiveness).toBeNull());
      await first.return();
      f.session.startTurn = async () => ({ turnId: "next" });
      const next = f.manager.streamAgent(f.agent.id, "B");
      await next.next();
      const nextRunId = f.state().runLiveness?.runId;
      interrupt.resolve();
      await canceled;
      expect(f.state().runLiveness).toMatchObject({ runId: nextRunId, turnId: "next" });
      expect(f.state().waitState?.reason).toBe("provider");
      f.emit({ type: "turn_completed", provider: "codex", turnId: "next" });
      await vi.waitFor(() => expect(f.state().runLiveness).toBeNull());
      await next.return();
    } finally {
      interrupt.resolve();
      await f.close();
    }
  });
});
