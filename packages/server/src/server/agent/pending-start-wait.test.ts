import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import { toAgentPayload } from "./agent-projections.js";
import { enrichAgentWaitPayload } from "./wait-state.js";
import { AgentSnapshotPayloadSchema } from "../messages.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentClient, AgentSession, AgentStreamEvent } from "./agent-sdk-types.js";
import type { InvocationAccounting } from "../usage/agent-invocation-accounting.js";
import {
  defaultTurnGitChangeCapture,
  type TurnGitChangeCapture,
} from "./turn-git-change-snapshot.js";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

async function setup(
  invocationAccounting?: InvocationAccounting,
  turnGitChangeCapture?: TurnGitChangeCapture,
) {
  const directory = mkdtempSync(join(tmpdir(), "paseo-pending-wait-"));
  let pending = deferred<{ turnId: string }>();
  let emit!: (event: AgentStreamEvent) => void;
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
    startTurn: vi.fn(() => pending.promise),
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
    interrupt: async () => pending.reject(new Error("Canceled pending start")),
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
    invocationAccounting,
    turnGitChangeCapture,
  });
  const agent = await manager.createAgent({ provider: "codex", cwd: directory }, undefined, {});
  return {
    manager,
    agent,
    session,
    emit: (event: AgentStreamEvent) => emit(event),
    pending: () => pending,
    retry: () => {
      pending = deferred();
    },
    close: async () => {
      await manager.closeAgent(agent.id);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

afterEach(() => vi.restoreAllMocks());
describe("real manager pending Provider start wait", () => {
  it.each(["turn_completed", "turn_canceled"] as const)(
    "resolves autonomous waiters after %s without requiring another state update",
    async (type) => {
      const fixture = await setup();
      try {
        fixture.emit({ type: "turn_started", provider: "codex", turnId: "autonomous" });
        await vi.waitFor(() =>
          expect(fixture.manager.getAgent(fixture.agent.id)?.lifecycle).toBe("running"),
        );
        const waiter = fixture.manager.waitForAgentEvent(fixture.agent.id);
        fixture.emit({ type, provider: "codex", turnId: "autonomous" });
        expect(
          await Promise.race([
            waiter.then((result) => result.status),
            new Promise((resolve) => setTimeout(() => resolve("pending"), 100)),
          ]),
        ).toBe("idle");
      } finally {
        await fixture.close();
      }
    },
  );

  it("keeps idle waiters pending until a reserved run actually reaches a terminal state", async () => {
    const fixture = await setup();
    try {
      const stream = fixture.manager.streamAgent(fixture.agent.id, "hello");
      const first = stream.next();
      void first.catch(() => {});
      await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
      const waiter = fixture.manager.waitForAgentEvent(fixture.agent.id);
      expect(
        await Promise.race([
          waiter.then(() => "resolved"),
          new Promise((resolve) => setTimeout(() => resolve("pending"), 25)),
        ]),
      ).toBe("pending");
      fixture.pending().resolve({ turnId: "turn" });
      expect((await first).value).toMatchObject({ type: "turn_started", turnId: "turn" });
      fixture.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      expect((await waiter).status).toBe("idle");
      await stream.return();
    } finally {
      fixture.pending().resolve({ turnId: "turn" });
      await fixture.close();
    }
  });

  it("publishes a wait before Git and prompt preparation and keeps the same timer", async () => {
    const baseline = deferred<{ repositories: [] }>();
    const composition = deferred<void>();
    const captureBaseline = vi.fn(() => baseline.promise);
    const fixture = await setup(undefined, {
      ...defaultTurnGitChangeCapture,
      captureBaseline,
    });
    const compose = vi.fn(async (_agent, prompt) => {
      await composition.promise;
      return prompt;
    });
    fixture.manager.setPromptContextComposer({ compose });
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const states: ReturnType<typeof toAgentPayload>[] = [];
    const unsubscribe = fixture.manager.subscribe(
      (event) => {
        if (event.type === "agent_state")
          states.push(enrichAgentWaitPayload(toAgentPayload(event.agent), event.agent));
      },
      { replayState: false },
    );
    try {
      const stream = fixture.manager.streamAgent(fixture.agent.id, "hello");
      const first = stream.next();
      void first.catch(() => {});
      await vi.waitFor(() => expect(captureBaseline).toHaveBeenCalledTimes(1));
      expect(fixture.session.startTurn).not.toHaveBeenCalled();
      expect(fixture.manager.getAgent(fixture.agent.id)?.waitState).toEqual({
        reason: "provider",
        since: new Date(1000).toISOString(),
      });
      expect(states.at(-1)?.waitState?.since).toBe(new Date(1000).toISOString());
      now = 6000;
      baseline.resolve({ repositories: [] });
      await vi.waitFor(() => expect(compose).toHaveBeenCalledTimes(1));
      expect(fixture.session.startTurn).not.toHaveBeenCalled();
      expect(fixture.manager.getAgent(fixture.agent.id)?.waitState?.since).toBe(
        new Date(1000).toISOString(),
      );
      now = 9000;
      composition.resolve();
      await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
      expect(fixture.manager.getAgent(fixture.agent.id)?.waitState?.since).toBe(
        new Date(1000).toISOString(),
      );
      fixture.pending().resolve({ turnId: "turn" });
      expect((await first).value).toMatchObject({ type: "turn_started", turnId: "turn" });
      fixture.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      await vi.waitFor(() =>
        expect(fixture.manager.getAgent(fixture.agent.id)?.waitState).toBeNull(),
      );
      await stream.return();
    } finally {
      baseline.resolve({ repositories: [] });
      composition.resolve();
      fixture.pending().resolve({ turnId: "turn" });
      unsubscribe();
      await fixture.close();
    }
  });

  it("publishes the wait during admission and retains its timer when the Provider starts", async () => {
    const admission = deferred<void>();
    const accounting: InvocationAccounting = {
      beforeStart: vi.fn(() => admission.promise),
      afterStart: async () => {},
      failed: async () => {},
    };
    const fixture = await setup(accounting);
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const states: ReturnType<typeof toAgentPayload>[] = [];
    const unsubscribe = fixture.manager.subscribe(
      (event) => {
        if (event.type === "agent_state")
          states.push(enrichAgentWaitPayload(toAgentPayload(event.agent), event.agent));
      },
      { replayState: false },
    );
    try {
      const first = fixture.manager.streamAgent(fixture.agent.id, "hello").next();
      const failure = expect(first).rejects.toThrow("Unavailable");
      await vi.waitFor(() => expect(accounting.beforeStart).toHaveBeenCalledTimes(1));
      expect(fixture.session.startTurn).not.toHaveBeenCalled();
      expect(fixture.manager.getAgent(fixture.agent.id)?.waitState).toEqual({
        reason: "provider",
        since: new Date(1000).toISOString(),
      });
      expect(states.at(-1)?.waitState?.since).toBe(new Date(1000).toISOString());
      now = 6000;
      admission.resolve();
      await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
      expect(fixture.manager.getAgent(fixture.agent.id)?.waitState?.since).toBe(
        new Date(1000).toISOString(),
      );
      fixture.pending().reject(new Error("Unavailable"));
      await failure;
      expect(fixture.manager.getAgent(fixture.agent.id)?.waitState).toBeNull();
    } finally {
      admission.resolve();
      unsubscribe();
      await fixture.close();
    }
  });

  it("publishes a ticking Provider wait while idle, retains it on acceptance, and clears completion", async () => {
    const fixture = await setup();
    const { manager, agent, session } = fixture;
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);
    const states: ReturnType<typeof toAgentPayload>[] = [];
    const unsubscribe = manager.subscribe(
      (event) => {
        if (event.type === "agent_state")
          states.push(enrichAgentWaitPayload(toAgentPayload(event.agent), event.agent));
      },
      { replayState: false },
    );
    try {
      const stream = manager.streamAgent(agent.id, "hello");
      const accepted = stream.next();
      await vi.waitFor(() => expect(session.startTurn).toHaveBeenCalledTimes(1));
      const waiting = manager.getAgent(agent.id)!;
      expect(waiting.lifecycle).toBe("idle");
      expect(waiting.activeTurnId).toBeNull();
      expect(waiting.waitState).toEqual({
        reason: "provider",
        since: new Date(1000).toISOString(),
      });
      expect(states.at(-1)).toMatchObject({
        status: "idle",
        activeTurn: null,
        waitState: waiting.waitState,
      });
      expect(AgentSnapshotPayloadSchema.parse(states.at(-1)).waitState).toEqual(waiting.waitState);
      now = 6000;
      await manager.setTitle(agent.id, "Waiting");
      expect(manager.getAgent(agent.id)?.waitState?.since).toBe(new Date(1000).toISOString());
      fixture.pending().resolve({ turnId: "turn" });
      expect((await accepted).value).toMatchObject({ type: "turn_started", turnId: "turn" });
      expect(manager.getAgent(agent.id)?.waitState?.since).toBe(new Date(1000).toISOString());
      fixture.emit({ type: "turn_completed", provider: "codex", turnId: "turn" });
      await vi.waitFor(() => expect(manager.getAgent(agent.id)?.waitState).toBeNull());
      await stream.return();
    } finally {
      unsubscribe();
      await fixture.close();
    }
  });

  it.each(["failure", "cancel"] as const)(
    "clears a pending %s and gives a retry its own timer",
    async (action) => {
      const fixture = await setup();
      const { manager, agent, session } = fixture;
      let now = 1000;
      vi.spyOn(Date, "now").mockImplementation(() => now);
      try {
        const first = manager.streamAgent(agent.id, "first").next();
        const failure = expect(first).rejects.toThrow(
          action === "cancel" ? "Canceled" : "Unavailable",
        );
        await vi.waitFor(() => expect(session.startTurn).toHaveBeenCalledTimes(1));
        expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("provider");
        if (action === "cancel") await manager.cancelAgentRun(agent.id);
        else fixture.pending().reject(new Error("Unavailable"));
        await failure;
        expect(manager.getAgent(agent.id)?.waitState).toBeNull();
        fixture.retry();
        now = 9000;
        const retry = manager.streamAgent(agent.id, "retry");
        const next = retry.next();
        const retryFailure = expect(next).rejects.toThrow("Unavailable");
        await vi.waitFor(() => expect(session.startTurn).toHaveBeenCalledTimes(2));
        expect(manager.getAgent(agent.id)?.waitState).toEqual({
          reason: "provider",
          since: new Date(9000).toISOString(),
        });
        fixture.pending().reject(new Error("Unavailable"));
        await retryFailure;
        expect(manager.getAgent(agent.id)?.waitState).toBeNull();
      } finally {
        await fixture.close();
      }
    },
  );

  it("clears acknowledged cancellation before the Provider start promise settles", async () => {
    const fixture = await setup();
    const { manager, agent, session } = fixture;
    const interrupt = vi.spyOn(session, "interrupt").mockResolvedValue();
    try {
      const first = manager.streamAgent(agent.id, "first").next();
      const outcome = first.catch((error: unknown) => error);
      await vi.waitFor(() => expect(session.startTurn).toHaveBeenCalledTimes(1));
      expect(manager.getAgent(agent.id)?.waitState?.reason).toBe("provider");
      const cancellation = manager.cancelAgentRun(agent.id);
      await vi.waitFor(() => {
        expect(interrupt).toHaveBeenCalledTimes(1);
        expect(manager.getAgent(agent.id)?.waitState).toBeNull();
      });
      await manager.setTitle(agent.id, "Still canceling");
      expect(manager.getAgent(agent.id)?.waitState).toBeNull();
      fixture.pending().reject(new Error("Canceled pending start"));
      expect(await outcome).toEqual(new Error("Canceled pending start"));
      expect(await cancellation).toEqual({ status: "settled" });
      expect(manager.getAgent(agent.id)?.waitState).toBeNull();
    } finally {
      await fixture.close();
    }
  });
});
