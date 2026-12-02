import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentManager, type ManagedAgent } from "./agent-manager.js";
import { AgentStorage } from "./agent-storage.js";
import { ensureAgentLoaded } from "./agent-loading.js";
import { PromptAdmission } from "./prompt-admission.js";
import type { AgentTimelineStore } from "./agent-timeline-store-types.js";
import { startAgentRun } from "./agent-prompt.js";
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
  registrationOptions: { withStorage?: boolean; durableTimelineStore?: AgentTimelineStore } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), "paseo-pending-wait-"));
  const storage = registrationOptions.withStorage
    ? new AgentStorage(join(directory, "agents"), createTestLogger())
    : undefined;
  let pending = deferred<{ turnId: string }>();
  const subscribers = new Set<(event: AgentStreamEvent) => void>();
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
      subscribers.add(callback);
      return () => {
        subscribers.delete(callback);
      };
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
    registry: storage,
    durableTimelineStore: registrationOptions.durableTimelineStore,
  });
  const agent = await manager.createAgent({ provider: "codex", cwd: directory }, undefined, {});
  return {
    manager,
    agent,
    session,
    client,
    storage,
    emit: (event: AgentStreamEvent) => {
      for (const callback of subscribers) callback(event);
    },
    pending: () => pending,
    retry: () => {
      pending = deferred();
    },
    close: async () => {
      if (manager.getAgent(agent.id)) await manager.closeAgent(agent.id);
      await storage?.flush();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
describe("real manager pending Provider start wait", () => {
  it.each(["title", "timeline", "runtime", "initial-persist", "mode", "final-persist"] as const)(
    "recovery fences registration held at %s across its deadline and preserves a newer loaded session",
    async (stage) => {
      const gate = deferred<void>();
      const latePersist = deferred<void>();
      const entered = vi.fn();
      let holdTimeline = false;
      const durableTimelineStore = {
        getLatestCommittedSeq: async () => {
          if (holdTimeline) {
            holdTimeline = false;
            entered();
            await gate.promise;
          }
          return 0;
        },
        bulkInsert: async () => {},
        deleteAgent: async () => {},
      } as unknown as AgentTimelineStore;
      const fixture = await setup(undefined, undefined, {
        withStorage: true,
        durableTimelineStore,
      });
      const storage = fixture.storage!;
      const replacement: AgentSession = {
        ...fixture.session,
        id: "recovery-registration",
        getRuntimeInfo: vi.fn(async () => {
          if (stage === "runtime") {
            entered();
            await gate.promise;
          }
          return { provider: "codex", sessionId: "recovery-registration" };
        }),
        getAvailableModes: vi.fn(async () => {
          if (stage === "mode") {
            entered();
            await gate.promise;
          }
          return [];
        }),
        subscribe: vi.fn(() => () => {}),
        close: vi.fn(async () => {}),
      };
      const newer: AgentSession = {
        ...fixture.session,
        id: "newer-registration",
        getRuntimeInfo: async () => ({ provider: "codex", sessionId: "newer-registration" }),
        subscribe: vi.fn(() => () => {}),
        close: vi.fn(async () => {}),
      };
      fixture.client.resumeSession = vi
        .fn()
        .mockResolvedValueOnce(replacement)
        .mockResolvedValue(newer);
      fixture.client.createSession = fixture.client.resumeSession;
      const get = storage.get.bind(storage);
      vi.spyOn(storage, "get").mockImplementationOnce(async (id) => {
        if (stage === "title") {
          entered();
          await gate.promise;
        }
        return get(id);
      });
      const applySnapshot = storage.applySnapshot.bind(storage);
      vi.spyOn(storage, "applySnapshot").mockImplementation(async (agent, options) => {
        if (
          agent.session === replacement &&
          ((stage === "initial-persist" && agent.lifecycle === "initializing") ||
            (stage === "final-persist" && agent.lifecycle === "idle"))
        ) {
          entered();
          await gate.promise;
        }
        await applySnapshot(agent, options);
        if (agent.session === replacement && ["initial-persist", "final-persist"].includes(stage))
          latePersist.resolve();
      });
      const published: string[] = [];
      const unsubscribe = fixture.manager.subscribe(
        (event) => {
          if (event.type === "agent_state" && event.agent.session === replacement)
            published.push(event.agent.lifecycle);
        },
        { replayState: false },
      );
      vi.useFakeTimers();
      const recovery = new PromptAdmission(60_000, "Provider recovery deadline exceeded");
      // Exercise the actual recovery callee, including disk timeline rehydration,
      // rather than replacing registration or delaying provider creation.
      const reload = (
        fixture.manager as unknown as {
          reloadAgentSessionInternal(
            id: string,
            overrides: undefined,
            options: {
              recovery: PromptAdmission;
              expectedSession: AgentSession;
              rehydrateFromDisk: boolean;
            },
          ): Promise<ManagedAgent>;
        }
      ).reloadAgentSessionInternal(fixture.agent.id, undefined, {
        recovery,
        expectedSession: fixture.session,
        rehydrateFromDisk: stage === "timeline",
      });
      const bounded = recovery.wait(reload).catch((error) => {
        recovery.abort(error);
        throw error;
      });
      const rejection = expect(bounded).rejects.toThrow("Provider recovery deadline exceeded");
      try {
        holdTimeline = stage === "timeline";
        await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
        expect(fixture.client.resumeSession).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000);
        await rejection;
        await vi.waitFor(() => expect(replacement.close).toHaveBeenCalledTimes(1));
        expect(replacement.subscribe).not.toHaveBeenCalled();
        expect(fixture.manager.getAgent(fixture.agent.id)).toBeNull();
        const loaded = await ensureAgentLoaded(fixture.agent.id, {
          agentManager: fixture.manager,
          agentStorage: storage,
          logger: createTestLogger(),
        });
        expect(loaded.session).toBe(newer);
        const newerRecord = await get(fixture.agent.id);
        gate.resolve();
        await vi.advanceTimersByTimeAsync(0);
        if (["initial-persist", "final-persist"].includes(stage)) await latePersist.promise;
        await expect(reload).rejects.toThrow(/deadline/);
        expect(fixture.manager.getAgent(fixture.agent.id)?.session).toBe(newer);
        expect(newer.subscribe).toHaveBeenCalledTimes(1);
        expect(newer.close).not.toHaveBeenCalled();
        expect(replacement.subscribe).not.toHaveBeenCalled();
        expect(replacement.close).toHaveBeenCalledTimes(1);
        expect(published).not.toContain("idle");
        expect(await get(fixture.agent.id)).toEqual(newerRecord);
      } finally {
        gate.resolve();
        recovery.abort(new Error("test cleanup"));
        await reload.catch(() => {});
        unsubscribe();
        vi.useRealTimers();
        await fixture.close();
      }
    },
  );

  it.each(["stalled", "rejected"] as const)(
    "actual startup-timeout recovery fences initializing registration with %s replacement close",
    async (closeOutcome) => {
      const fixture = await setup(
        undefined,
        {
          ...defaultTurnGitChangeCapture,
          captureBaseline: async () => ({ repositories: [] }),
        },
        { withStorage: true },
      );
      const gate = deferred<void>();
      const entered = vi.fn();
      const close = deferred<void>();
      const replacement: AgentSession = {
        ...fixture.session,
        id: "replacement",
        subscribe: vi.fn(() => () => {}),
        close: vi.fn(() => close.promise),
      };
      fixture.client.resumeSession = vi.fn(async () => replacement);
      fixture.client.createSession = fixture.client.resumeSession;
      vi.spyOn(fixture.session, "interrupt").mockResolvedValue();
      const storage = fixture.storage!;
      const applySnapshot = storage.applySnapshot.bind(storage);
      vi.spyOn(storage, "applySnapshot").mockImplementation(async (agent, options) => {
        if (agent.session === replacement && agent.lifecycle === "initializing") {
          entered();
          await gate.promise;
        }
        await applySnapshot(agent, options);
      });
      const published: string[] = [];
      const unsubscribe = fixture.manager.subscribe(
        (event) => {
          if (event.type === "agent_state" && event.agent.session === replacement)
            published.push(event.agent.lifecycle);
        },
        { replayState: false },
      );
      vi.useFakeTimers();
      const dispatch = startAgentRun(fixture.manager, fixture.agent.id, "B", createTestLogger(), {
        awaitStartup: true,
      });
      const rejection = expect(dispatch).rejects.toThrow("run did not start within 60 seconds");
      try {
        await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
        await vi.advanceTimersByTimeAsync(60_000);
        await rejection;
        await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
        expect(fixture.client.resumeSession).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(replacement.close).toHaveBeenCalledTimes(1);
        expect(fixture.manager.getAgent(fixture.agent.id)).toBeNull();
        await vi.advanceTimersByTimeAsync(3_000);
        gate.resolve();
        if (closeOutcome === "rejected") close.reject(new Error("late replacement close failure"));
        else close.resolve();
        fixture.pending().resolve({ turnId: "late-B" });
        await vi.advanceTimersByTimeAsync(0);
        expect(replacement.subscribe).not.toHaveBeenCalled();
        expect(published).toEqual([]);
        expect(fixture.manager.getAgent(fixture.agent.id)).toBeNull();
      } finally {
        gate.resolve();
        close.resolve();
        fixture.pending().resolve({ turnId: "late-B" });
        unsubscribe();
        vi.useRealTimers();
        await fixture.close();
      }
    },
  );

  it.each(["stalled", "rejected"] as const)(
    "actual recovery closes its replacement while the old closed snapshot remains held with %s cleanup",
    async (closeOutcome) => {
      const fixture = await setup(
        undefined,
        {
          ...defaultTurnGitChangeCapture,
          captureBaseline: async () => ({ repositories: [] }),
        },
        { withStorage: true },
      );
      const gate = deferred<void>();
      const persisted = deferred<void>();
      const entered = vi.fn();
      const close = deferred<void>();
      const replacement: AgentSession = {
        ...fixture.session,
        id: "replacement",
        subscribe: vi.fn(() => () => {}),
        close: vi.fn(() => close.promise),
      };
      const subscribers = new Set<(event: AgentStreamEvent) => void>();
      const newer: AgentSession = {
        ...fixture.session,
        id: "newer",
        getRuntimeInfo: async () => ({ provider: "codex", sessionId: "newer" }),
        subscribe: vi.fn((callback) => {
          subscribers.add(callback);
          return () => subscribers.delete(callback);
        }),
        close: vi.fn(async () => {}),
      };
      fixture.client.createSession = vi
        .fn()
        .mockResolvedValueOnce(replacement)
        .mockResolvedValue(newer);
      fixture.client.resumeSession = fixture.client.createSession;
      vi.spyOn(fixture.session, "interrupt").mockResolvedValue();
      const storage = fixture.storage!;
      const applySnapshot = storage.applySnapshot.bind(storage);
      let held = false;
      vi.spyOn(storage, "applySnapshot").mockImplementation(async (agent, options) => {
        if (!held && agent.lifecycle === "closed") {
          held = true;
          entered();
          await gate.promise;
          await applySnapshot(agent, options);
          persisted.resolve();
          return;
        }
        await applySnapshot(agent, options);
      });
      const published: string[] = [];
      const unsubscribe = fixture.manager.subscribe(
        (event) => {
          if (event.type === "agent_state" && event.agent.session === replacement)
            published.push(event.agent.lifecycle);
        },
        { replayState: false },
      );
      vi.useFakeTimers();
      const dispatch = startAgentRun(fixture.manager, fixture.agent.id, "B", createTestLogger(), {
        awaitStartup: true,
      });
      const rejection = expect(dispatch).rejects.toThrow("run did not start within 60 seconds");
      try {
        await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
        await vi.advanceTimersByTimeAsync(60_000);
        await rejection;
        await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
        expect(fixture.client.createSession).toHaveBeenCalledTimes(1);
        expect(fixture.manager.getAgent(fixture.agent.id)).toBeNull();
        await vi.advanceTimersByTimeAsync(60_000);
        expect(replacement.close).toHaveBeenCalledTimes(1);
        const cleanup = (
          fixture.manager as unknown as {
            quarantinedSessions: WeakMap<AgentSession, Promise<void>>;
          }
        ).quarantinedSessions.get(replacement);
        expect(cleanup).toBeDefined();
        const cleaned = vi.fn();
        void cleanup!.then(cleaned);
        expect(cleaned).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(3_000);
        expect(cleaned).toHaveBeenCalledTimes(1);
        const loaded = await ensureAgentLoaded(fixture.agent.id, {
          agentManager: fixture.manager,
          agentStorage: storage,
          logger: createTestLogger(),
        });
        expect(loaded.session).toBe(newer);
        for (const callback of subscribers)
          callback({
            type: "timeline",
            provider: "codex",
            item: { type: "assistant_message", text: "Newer timeline survives old closure" },
          });
        await vi.waitFor(async () =>
          expect(await fixture.manager.getLastAssistantMessage(fixture.agent.id)).toContain(
            "Newer timeline survives old closure",
          ),
        );
        const newerText = await fixture.manager.getLastAssistantMessage(fixture.agent.id);
        const newerRecord = await storage.get(fixture.agent.id);
        gate.resolve();
        await persisted.promise;
        if (closeOutcome === "rejected") close.reject(new Error("late replacement close failed"));
        await vi.advanceTimersByTimeAsync(0);
        expect(replacement.close).toHaveBeenCalledTimes(1);
        expect(replacement.subscribe).not.toHaveBeenCalled();
        expect(published).toEqual([]);
        expect(fixture.manager.getAgent(fixture.agent.id)?.session).toBe(newer);
        expect(newer.subscribe).toHaveBeenCalledTimes(1);
        expect(newer.close).not.toHaveBeenCalled();
        expect(await fixture.manager.getLastAssistantMessage(fixture.agent.id)).toBe(newerText);
        expect(await storage.get(fixture.agent.id)).toEqual(newerRecord);
      } finally {
        gate.resolve();
        close.resolve();
        fixture.pending().resolve({ turnId: "late-B" });
        unsubscribe();
        vi.useRealTimers();
        await fixture.close();
      }
    },
  );

  it.each(["old", "replacement"] as const)(
    "recovery held at old closure cannot close a newer registration sharing the %s runtime",
    async (sharedRuntime) => {
      const fixture = await setup(undefined, undefined, { withStorage: true });
      const storage = fixture.storage!;
      const gate = deferred<void>();
      const persisted = deferred<void>();
      const entered = vi.fn();
      vi.spyOn(fixture.session, "close").mockResolvedValue();
      const replacement: AgentSession = {
        ...fixture.session,
        id: "replacement",
        close: vi.fn(async () => {}),
        subscribe: vi.fn(() => () => {}),
      };
      const newer = sharedRuntime === "old" ? fixture.session : replacement;
      fixture.client.createSession = vi
        .fn()
        .mockResolvedValueOnce(replacement)
        .mockResolvedValue(newer);
      fixture.client.resumeSession = fixture.client.createSession;
      const applySnapshot = storage.applySnapshot.bind(storage);
      let held = false;
      vi.spyOn(storage, "applySnapshot").mockImplementation(async (agent, options) => {
        if (!held && agent.lifecycle === "closed") {
          held = true;
          entered();
          await gate.promise;
          await applySnapshot(agent, options);
          persisted.resolve();
          return;
        }
        await applySnapshot(agent, options);
      });
      vi.useFakeTimers();
      const recovery = new PromptAdmission(60_000, "Provider recovery deadline exceeded");
      const reload = (
        fixture.manager as unknown as {
          reloadAgentSessionInternal(
            id: string,
            overrides: undefined,
            options: { recovery: PromptAdmission; rehydrateFromDisk: boolean },
          ): Promise<ManagedAgent>;
        }
      ).reloadAgentSessionInternal(fixture.agent.id, undefined, {
        recovery,
        rehydrateFromDisk: true,
      });
      const result = reload.catch((error: unknown) => error);
      try {
        await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
        const loaded = await ensureAgentLoaded(fixture.agent.id, {
          agentManager: fixture.manager,
          agentStorage: storage,
          logger: createTestLogger(),
        });
        expect(loaded.session).toBe(newer);
        const newerRecord = await storage.get(fixture.agent.id);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(await result).toBeInstanceOf(Error);
        expect(newer.close).not.toHaveBeenCalled();
        expect(
          sharedRuntime === "old" ? replacement.close : fixture.session.close,
        ).toHaveBeenCalledTimes(1);
        gate.resolve();
        await persisted.promise;
        await vi.advanceTimersByTimeAsync(0);
        expect(newer.close).not.toHaveBeenCalled();
        expect(fixture.manager.getAgent(fixture.agent.id)?.session).toBe(newer);
        expect(await storage.get(fixture.agent.id)).toEqual(newerRecord);
      } finally {
        gate.resolve();
        recovery.abort(new Error("test cleanup"));
        await result;
        vi.useRealTimers();
        await fixture.close();
      }
    },
  );

  it.each([false, true])(
    "a newer ensureAgentLoaded registration wins while recovery awaits its title (shared runtime: %s)",
    async (sharedRuntime) => {
      const fixture = await setup(undefined, undefined, { withStorage: true });
      const storage = fixture.storage!;
      const title = deferred<void>();
      const entered = vi.fn();
      const replacement: AgentSession = {
        ...fixture.session,
        id: "recovery",
        subscribe: vi.fn(() => () => {}),
        close: vi.fn(async () => {}),
      };
      const newer: AgentSession = sharedRuntime
        ? replacement
        : {
            ...fixture.session,
            id: "newer",
            getRuntimeInfo: async () => ({ provider: "codex", sessionId: "newer" }),
            subscribe: vi.fn(() => () => {}),
            close: vi.fn(async () => {}),
          };
      fixture.client.resumeSession = vi
        .fn()
        .mockResolvedValueOnce(replacement)
        .mockResolvedValue(newer);
      const get = storage.get.bind(storage);
      vi.spyOn(storage, "get").mockImplementationOnce(async (id) => {
        entered();
        await title.promise;
        return get(id);
      });
      const recovery = new PromptAdmission(60_000);
      const reload = (
        fixture.manager as unknown as {
          reloadAgentSessionInternal(
            id: string,
            overrides: undefined,
            options: { recovery: PromptAdmission },
          ): Promise<ManagedAgent>;
        }
      ).reloadAgentSessionInternal(fixture.agent.id, undefined, { recovery });
      const result = reload.catch((error: unknown) => error);
      try {
        await vi.waitFor(() => expect(entered).toHaveBeenCalledTimes(1));
        expect(fixture.manager.getAgent(fixture.agent.id)).toBeNull();
        const loaded = await ensureAgentLoaded(fixture.agent.id, {
          agentManager: fixture.manager,
          agentStorage: storage,
          logger: createTestLogger(),
        });
        expect(loaded.session).toBe(newer);
        title.resolve();
        expect(await result).toBeInstanceOf(Error);
        expect(fixture.manager.getAgent(fixture.agent.id)?.session).toBe(newer);
        expect(replacement.close).toHaveBeenCalledTimes(sharedRuntime ? 0 : 1);
        expect(replacement.subscribe).toHaveBeenCalledTimes(sharedRuntime ? 1 : 0);
        expect(newer.close).not.toHaveBeenCalled();
        expect(newer.subscribe).toHaveBeenCalledTimes(1);
      } finally {
        title.resolve();
        recovery.dispose();
        await result;
        await fixture.close();
      }
    },
  );

  it("closes a late recovery session without registering it or leaking its close failure", async () => {
    const fixture = await setup(undefined, {
      ...defaultTurnGitChangeCapture,
      captureBaseline: async () => ({ repositories: [] }),
    });
    const replacement = deferred<AgentSession>();
    const closeLate = vi.fn(async () => {
      throw new Error("late replacement close failed");
    });
    fixture.client.createSession = vi.fn(() => replacement.promise);
    fixture.client.resumeSession = fixture.client.createSession;
    vi.spyOn(fixture.session, "interrupt").mockResolvedValue();
    vi.useFakeTimers();
    const dispatch = startAgentRun(fixture.manager, fixture.agent.id, "B", createTestLogger(), {
      awaitStartup: true,
    });
    const rejection = expect(dispatch).rejects.toThrow("run did not start within 60 seconds");
    try {
      await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(65_000);
      await rejection;
      await vi.waitFor(() => expect(fixture.client.createSession).toHaveBeenCalledTimes(1));
      await vi.advanceTimersByTimeAsync(60_000);
      replacement.resolve({ ...fixture.session, id: "late-session", close: closeLate });
      await vi.advanceTimersByTimeAsync(10);
      expect(closeLate).toHaveBeenCalledTimes(1);
      expect(fixture.manager.getAgent(fixture.agent.id)?.session).toBe(fixture.session);
      expect(() => fixture.manager.streamAgent(fixture.agent.id, "retry")).toThrow(/quarantined/);
    } finally {
      fixture.pending().resolve({ turnId: "late-B" });
      vi.useRealTimers();
      await fixture.close();
    }
  });
  it.each(["failed", "stalled"] as const)(
    "startup timeout interrupts and closes the owned session even when recovery creation is %s",
    async (recovery) => {
      const fixture = await setup(undefined, {
        ...defaultTurnGitChangeCapture,
        captureBaseline: async () => ({ repositories: [] }),
      });
      const interrupt = vi.spyOn(fixture.session, "interrupt").mockResolvedValue();
      const close = vi.spyOn(fixture.session, "close");
      fixture.client.createSession = vi.fn(() =>
        recovery === "failed"
          ? Promise.reject(new Error("replacement creation failed"))
          : new Promise(() => {}),
      );
      fixture.client.resumeSession = fixture.client.createSession;
      vi.useFakeTimers();
      const dispatch = startAgentRun(fixture.manager, fixture.agent.id, "B", createTestLogger(), {
        awaitStartup: true,
      });
      const rejection = expect(dispatch).rejects.toThrow("run did not start within 60 seconds");
      try {
        await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
        await vi.advanceTimersByTimeAsync(65_000);
        await rejection;
        expect(interrupt).toHaveBeenCalledTimes(1);
        expect(close).toHaveBeenCalledTimes(1);
        await vi.waitFor(() => expect(fixture.client.createSession).toHaveBeenCalledTimes(1));
        expect(fixture.manager.hasInFlightRun(fixture.agent.id)).toBe(false);
        expect(() => fixture.manager.streamAgent(fixture.agent.id, "retry")).toThrow(/quarantined/);
        fixture.pending().resolve({ turnId: "late-B" });
        fixture.emit({ type: "turn_started", provider: "codex", turnId: "late-B" });
        await vi.advanceTimersByTimeAsync(60_000);
        expect(fixture.manager.getAgent(fixture.agent.id)?.activeForegroundTurnId).toBeNull();
      } finally {
        fixture.pending().resolve({ turnId: "late-B" });
        vi.useRealTimers();
        await fixture.close();
      }
    },
  );
  it("opt-in timeout cancels pending startup so late provider acceptance cannot publish a turn", async () => {
    const fixture = await setup(undefined, {
      ...defaultTurnGitChangeCapture,
      captureBaseline: async () => ({ repositories: [] }),
    });
    const accepted: string[] = [];
    const unsubscribe = fixture.manager.subscribe((event) => {
      if (event.type === "agent_stream" && event.event.type === "turn_started")
        accepted.push(event.event.turnId!);
    });
    const close = vi.spyOn(fixture.session, "close");
    vi.spyOn(fixture.session, "interrupt").mockResolvedValue(undefined);
    fixture.client.createSession = async () => ({
      ...fixture.session,
      id: "fresh-session",
      subscribe: () => () => {},
      close: async () => {},
    });
    fixture.client.resumeSession = fixture.client.createSession;
    vi.useFakeTimers();
    const startedAt = Date.now();
    const options = { awaitStartup: true };
    const dispatch = startAgentRun(
      fixture.manager,
      fixture.agent.id,
      "selected",
      createTestLogger(),
      options,
    );
    const rejection = expect(dispatch).rejects.toThrow("run did not start within 60 seconds");
    try {
      await vi.waitFor(() => expect(fixture.session.startTurn).toHaveBeenCalledTimes(1));
      await vi.advanceTimersToNextTimerAsync();
      await rejection;
      expect(Date.now() - startedAt).toBeLessThanOrEqual(60_100);
      vi.useRealTimers();
      fixture.pending().resolve({ turnId: "late-turn" });
      fixture.emit({ type: "turn_started", provider: "codex", turnId: "late-turn" });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(accepted).toEqual([]);
      await vi.waitFor(() => expect(close).toHaveBeenCalled());
      expect(fixture.manager.hasInFlightRun(fixture.agent.id)).toBe(false);
    } finally {
      fixture.pending().resolve({ turnId: "late-turn" });
      fixture.emit({ type: "turn_completed", provider: "codex", turnId: "late-turn" });
      unsubscribe();
      vi.useRealTimers();
      await fixture.close();
    }
  });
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
