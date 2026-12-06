import { afterEach, describe, expect, it, vi } from "vitest";
import type { CachedTimeline } from "@/runtime/replica-cache";
import {
  selectAgentTimelineState,
  selectAgentUnsettledTurn,
  useSessionStore,
} from "@/stores/session-store";
import type { StreamItem } from "@/types/stream";
import { createTimelineReplica, createViewedTimelineOwner } from "./viewed-timeline-sync";

const SERVER_ID = "timeline-replica-host";
const AGENT_ID = "agent-1";

function item(id: string, text: string, seq: number): StreamItem {
  return {
    kind: "assistant_message",
    id,
    text,
    timestamp: new Date("2026-08-26T10:00:00.000Z"),
    timelineCursor: { epoch: "epoch-1", seq, anchorSeq: seq },
  };
}

function cachedTimeline(): CachedTimeline {
  return {
    agentId: AGENT_ID,
    items: [item("cached", "cached", 4)],
    range: { epoch: "epoch-1", startSeq: 1, endSeq: 4 },
    hasOlder: true,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

afterEach(() => useSessionStore.getState().clearSession(SERVER_ID));

describe("timeline cache races", () => {
  it.each(["release", "dispose"] as const)(
    "does not resurrect a timeline when %s cancels its pending cache read",
    async (operation) => {
      useSessionStore.getState().initializeSession(SERVER_ID, null);
      const read = deferred<CachedTimeline>();
      const replica = createTimelineReplica({
        serverId: SERVER_ID,
        storage: {
          readTimeline: () => read.promise,
          commitTimeline: () => undefined,
        },
        prepareAgent: async () => undefined,
      });
      const preparation = replica.prepare(AGENT_ID);
      if (operation === "release") replica.release(AGENT_ID);
      else replica.dispose?.();
      read.resolve(cachedTimeline());
      await preparation;

      const session = useSessionStore.getState().sessions[SERVER_ID];
      expect(selectAgentTimelineState(session, AGENT_ID)).toEqual({ status: "cold" });
      expect(replica.readCursor(AGENT_ID)).toBeUndefined();
      expect(session?.agentCachedTimelineRestored.has(AGENT_ID)).toBe(false);
    },
  );

  it.each(["removed", "replaced"] as const)(
    "does not retain cache state after its session is %s",
    async (operation) => {
      useSessionStore.getState().initializeSession(SERVER_ID, null, 1);
      const read = deferred<CachedTimeline>();
      const replica = createTimelineReplica({
        serverId: SERVER_ID,
        storage: {
          readTimeline: () => read.promise,
          commitTimeline: () => undefined,
        },
        prepareAgent: async () => undefined,
      });
      const preparation = replica.prepare(AGENT_ID);
      useSessionStore.getState().clearSession(SERVER_ID);
      if (operation === "replaced") {
        useSessionStore.getState().initializeSession(SERVER_ID, null, 2);
      }
      read.resolve(cachedTimeline());
      await preparation;

      const session = useSessionStore.getState().sessions[SERVER_ID];
      expect(selectAgentTimelineState(session, AGENT_ID)).toEqual({ status: "cold" });
      expect(replica.readCursor(AGENT_ID)).toBeUndefined();
      expect(session?.agentCachedTimelineRestored.has(AGENT_ID) ?? false).toBe(false);
    },
  );

  it("keeps a new preparation owned when the released read finishes first", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const oldRead = deferred<CachedTimeline>();
    const newRead = deferred<CachedTimeline>();
    const readTimeline = vi
      .fn()
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValue(newRead.promise);
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline, commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });
    const oldPreparation = replica.prepare(AGENT_ID);
    replica.release(AGENT_ID);
    const newPreparation = replica.prepare(AGENT_ID);
    oldRead.resolve(cachedTimeline());
    await oldPreparation;
    const samePreparation = replica.prepare(AGENT_ID);
    expect(readTimeline).toHaveBeenCalledTimes(2);
    expect(replica.readCursor(AGENT_ID)).toBeUndefined();

    const current = {
      ...cachedTimeline(),
      items: [item("new-cache", "new", 8)],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 8 },
    };
    newRead.resolve(current);
    await Promise.all([newPreparation, samePreparation]);
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toEqual({ status: "painted", items: current.items });
    expect(replica.readCursor(AGENT_ID)?.endSeq).toBe(8);
  });

  it("does not mark a replacement session restored while agent preparation is pending", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null, 1);
    const agentPreparation = deferred<void>();
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline: async () => cachedTimeline(), commitTimeline: () => undefined },
      prepareAgent: () => agentPreparation.promise,
    });
    const preparation = replica.prepare(AGENT_ID);
    await expect
      .poll(
        () =>
          selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID).status,
      )
      .toBe("painted");
    useSessionStore.getState().clearSession(SERVER_ID);
    useSessionStore.getState().initializeSession(SERVER_ID, null, 2);
    agentPreparation.resolve();
    await preparation;
    expect(
      useSessionStore.getState().sessions[SERVER_ID]?.agentCachedTimelineRestored.has(AGENT_ID),
    ).toBe(false);
    expect(replica.readCursor(AGENT_ID)).toBeUndefined();
  });

  it("cancels its pending cache read when the viewed owner closes", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const read = deferred<CachedTimeline>();
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline: () => read.promise, commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });
    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica,
      replaceDemandedAgentIds: () => undefined,
      applyTurnLiveness: () => undefined,
      ports: {
        readCursor: () => undefined,
        fetchPage: async () => ({ hasNewer: false, endCursor: null }),
        fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        canCheckFreshness: () => false,
        reportError: (error) => {
          throw error;
        },
      },
    });
    owner.replaceVisibleAgentIds("pane", [AGENT_ID]);
    const preparation = replica.prepare(AGENT_ID);
    owner.dispose();
    read.resolve(cachedTimeline());
    await preparation;
    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toEqual({ status: "cold" });
  });

  it.each([1, 2])(
    "restores with a shared replica after owner replacement at generation %s",
    async (generation) => {
      useSessionStore.getState().initializeSession(SERVER_ID, null, 1);
      const oldRead = deferred<CachedTimeline>();
      const newRead = deferred<CachedTimeline>();
      const readTimeline = vi
        .fn()
        .mockReturnValueOnce(oldRead.promise)
        .mockReturnValue(newRead.promise);
      const replica = createTimelineReplica({
        serverId: SERVER_ID,
        storage: { readTimeline, commitTimeline: () => undefined },
        prepareAgent: async () => undefined,
      });
      const createOwner = () =>
        createViewedTimelineOwner({
          serverId: SERVER_ID,
          replica,
          replaceDemandedAgentIds: () => undefined,
          applyTurnLiveness: () => undefined,
          ports: {
            readCursor: () => undefined,
            fetchPage: async () => ({ hasNewer: false, endCursor: null }),
            fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
            observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
            canCheckFreshness: () => false,
            reportError: (error) => {
              throw error;
            },
          },
        });
      const oldOwner = createOwner();
      oldOwner.replaceVisibleAgentIds("pane", [AGENT_ID]);
      const oldPreparation = replica.prepare(AGENT_ID);
      oldOwner.dispose();
      if (generation === 2) {
        useSessionStore.getState().clearSession(SERVER_ID);
        useSessionStore.getState().initializeSession(SERVER_ID, null, 2);
      }
      const newOwner = createOwner();
      try {
        newOwner.replaceVisibleAgentIds("pane", [AGENT_ID]);
        const newPreparation = replica.prepare(AGENT_ID);
        expect(readTimeline).toHaveBeenCalledTimes(2);
        oldRead.resolve(cachedTimeline());
        await oldPreparation;
        expect(
          selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
        ).toEqual({ status: "cold" });
        expect(replica.readCursor(AGENT_ID)).toBeUndefined();
        const current = { ...cachedTimeline(), items: [item("replacement", "replacement", 4)] };
        newRead.resolve(current);
        await newPreparation;
        expect(
          selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
        ).toEqual({ status: "painted", items: current.items });
        expect(replica.readCursor(AGENT_ID)?.endSeq).toBe(4);
      } finally {
        oldRead.resolve(cachedTimeline());
        newRead.resolve(cachedTimeline());
        newOwner.dispose();
      }
    },
  );

  it("keeps a reopened archived preparation pending after its predecessor finishes", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null, 1);
    useSessionStore.getState().setHasHydratedAgents(SERVER_ID, true);
    const oldMetadata = deferred<void>();
    const oldRead = deferred<CachedTimeline>();
    const newRead = deferred<CachedTimeline>();
    const readTimeline = vi
      .fn()
      .mockReturnValueOnce(oldRead.promise)
      .mockReturnValue(newRead.promise);
    const prepareAgent = vi
      .fn()
      .mockReturnValueOnce(oldMetadata.promise)
      .mockResolvedValue(undefined);
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline, commitTimeline: () => undefined },
      prepareAgent,
    });
    const owner = createViewedTimelineOwner({
      serverId: SERVER_ID,
      replica,
      replaceDemandedAgentIds: () => undefined,
      applyTurnLiveness: () => undefined,
      ports: {
        readCursor: () => undefined,
        fetchPage: async () => ({ hasNewer: false, endCursor: null }),
        fetchLatestTail: async () => ({ hasNewer: false, endCursor: null }),
        observe: () => ({ ready: Promise.resolve(), release: async () => undefined }),
        canCheckFreshness: () => false,
        reportError: (error) => {
          throw error;
        },
      },
    });
    try {
      owner.replaceVisibleAgentIds("pane", [AGENT_ID]);
      const oldPreparation = replica.prepare(AGENT_ID);
      oldRead.resolve(cachedTimeline());
      await expect
        .poll(
          () =>
            selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID)
              .status,
        )
        .toBe("painted");
      owner.replaceVisibleAgentIds("pane", []);
      owner.replaceVisibleAgentIds("pane", [AGENT_ID]);
      const newPreparation = replica.prepare(AGENT_ID);
      expect(readTimeline).toHaveBeenCalledTimes(2);
      oldMetadata.resolve();
      await oldPreparation;
      await Promise.resolve();
      owner.dispose();
      newRead.resolve(cachedTimeline());
      await newPreparation;
      const session = useSessionStore.getState().sessions[SERVER_ID];
      expect(selectAgentTimelineState(session, AGENT_ID)).toEqual({ status: "cold" });
      expect(replica.readCursor(AGENT_ID)).toBeUndefined();
      expect(session?.agentCachedTimelineRestored.has(AGENT_ID)).toBe(false);
    } finally {
      oldMetadata.resolve();
      oldRead.resolve(cachedTimeline());
      newRead.resolve(cachedTimeline());
      owner.dispose();
    }
  });

  it("cannot start another cache preparation after disposal", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const readTimeline = vi.fn(async () => cachedTimeline());
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: { readTimeline, commitTimeline: () => undefined },
      prepareAgent: async () => undefined,
    });
    replica.dispose?.();
    await replica.prepare(AGENT_ID);
    expect(readTimeline).not.toHaveBeenCalled();
  });

  it("keeps a cached turn settled when a newer preparation is still pending", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    const oldRead = deferred<CachedTimeline>();
    const newRead = deferred<CachedTimeline>();
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: vi.fn().mockReturnValueOnce(oldRead.promise).mockReturnValue(newRead.promise),
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });
    const oldPreparation = replica.prepare(AGENT_ID);
    replica.release(AGENT_ID);
    const preparation = replica.prepare(AGENT_ID);
    replica.catchUpSettled(AGENT_ID);
    oldRead.resolve(cachedTimeline());
    await oldPreparation;
    newRead.resolve({
      ...cachedTimeline(),
      unsettledTurn: {
        turnId: "settled-turn",
        startedAt: new Date(0),
      },
    });
    await preparation;
    expect(
      selectAgentUnsettledTurn(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
    ).toBeUndefined();
  });

  it("paints cached history before slow agent route preparation finishes", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let finishAgentPreparation!: () => void;
    const agentPreparation = new Promise<void>((resolve) => {
      finishAgentPreparation = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: async () => cachedTimeline(),
        commitTimeline: () => undefined,
      },
      prepareAgent: () => agentPreparation,
    });

    const preparation = replica.prepare(AGENT_ID);

    await expect
      .poll(() =>
        selectAgentTimelineState(useSessionStore.getState().sessions[SERVER_ID], AGENT_ID),
      )
      .toEqual({ status: "painted", items: cachedTimeline().items });

    finishAgentPreparation();
    await preparation;
  });
  it("keeps live rows that arrive while cached history is being restored", async () => {
    useSessionStore.getState().initializeSession(SERVER_ID, null);
    let release!: (value: CachedTimeline) => void;
    const read = new Promise<CachedTimeline>((resolve) => {
      release = resolve;
    });
    const replica = createTimelineReplica({
      serverId: SERVER_ID,
      storage: {
        readTimeline: () => read,
        commitTimeline: () => undefined,
      },
      prepareAgent: async () => undefined,
    });

    const preparation = replica.prepare(AGENT_ID);
    useSessionStore.getState().setAgentStreamState(SERVER_ID, AGENT_ID, {
      head: [item("live", "live", 5)],
    });
    release(cachedTimeline());
    await preparation;

    const session = useSessionStore.getState().sessions[SERVER_ID];
    expect([
      ...(session?.agentStreamTail.get(AGENT_ID) ?? []),
      ...(session?.agentStreamHead.get(AGENT_ID) ?? []),
    ]).toEqual([item("cached", "cached", 4), item("live", "live", 5)]);
  });
});
