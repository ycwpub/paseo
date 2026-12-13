// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { QueuedInputProjection } from "@getpaseo/protocol/queued-input-messages";
import {
  useDaemonQueuedInput,
  type DaemonQueuedInputPort,
} from "@/composer/use-daemon-queued-input";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function record(
  inputId: string,
  status: QueuedInputProjection["status"],
  revision = 1,
): QueuedInputProjection {
  return {
    inputId,
    agentId: "agent",
    revision,
    status,
    prompt: inputId,
    resources: { selectedMcpServerIds: [], selectedSkillIds: [] },
  };
}

function createPort(overrides: Partial<DaemonQueuedInputPort> = {}): DaemonQueuedInputPort & {
  listQueuedInputs: ReturnType<typeof vi.fn>;
  editQueuedInput: ReturnType<typeof vi.fn>;
  reorderQueuedInputs: ReturnType<typeof vi.fn>;
  deleteQueuedInput: ReturnType<typeof vi.fn>;
  steerQueuedInput: ReturnType<typeof vi.fn>;
  reconcileQueuedInput: ReturnType<typeof vi.fn>;
} {
  return {
    listQueuedInputs: vi.fn(async () => ({ records: [] })),
    editQueuedInput: vi.fn(async () => ({ record: null })),
    reorderQueuedInputs: vi.fn(async () => ({})),
    deleteQueuedInput: vi.fn(async () => ({ record: null })),
    steerQueuedInput: vi.fn(async () => ({ status: "accepted", expectedTurnId: "turn" })),
    reconcileQueuedInput: vi.fn(async () => ({ record: null })),
    ...overrides,
  } as DaemonQueuedInputPort & {
    listQueuedInputs: ReturnType<typeof vi.fn>;
    editQueuedInput: ReturnType<typeof vi.fn>;
    reorderQueuedInputs: ReturnType<typeof vi.fn>;
    deleteQueuedInput: ReturnType<typeof vi.fn>;
    steerQueuedInput: ReturnType<typeof vi.fn>;
    reconcileQueuedInput: ReturnType<typeof vi.fn>;
  };
}

describe("useDaemonQueuedInput", () => {
  it.each(["new-workspace", "new-workspace:draft:draft_123", "draft:host:draft_123"])(
    "does not query draft %s before its agent exists",
    async (draftKey) => {
      const port = createPort();
      const { result, rerender } = renderHook(
        ({ agentId, hasAgent }) =>
          useDaemonQueuedInput({ client: port, agentId, enabled: true, hasAgent }),
        { initialProps: { agentId: draftKey, hasAgent: false } },
      );
      await act(async () => undefined);
      expect(port.listQueuedInputs).not.toHaveBeenCalled();
      expect(result.current.error).toBeNull();
      expect(result.current.entries).toEqual([]);

      rerender({ agentId: "created-agent", hasAgent: true });
      await act(async () => undefined);
      expect(port.listQueuedInputs).toHaveBeenCalledTimes(1);
      expect(port.listQueuedInputs).toHaveBeenCalledWith("created-agent");
      expect(result.current.phase).toBe("ready");
    },
  );

  it("lists once on mount and surfaces sorted authoritative entries", async () => {
    const port = createPort({
      listQueuedInputs: vi.fn(async () => ({
        records: [
          record("delivered-1", "delivered"),
          record("queued-1", "queued"),
          record("unknown-1", "unknown"),
        ],
      })),
    });
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);

    expect(port.listQueuedInputs).toHaveBeenCalledTimes(1);
    expect(port.listQueuedInputs).toHaveBeenCalledWith("agent");
    expect(result.current.phase).toBe("ready");
    expect(result.current.entries.map((entry) => entry.inputId)).toEqual(["queued-1", "unknown-1"]);
    expect(result.current.entries[0].statusKind).toBe("mutable");
    expect(result.current.entries[1].statusKind).toBe("uncertain");
  });

  it("automatically refreshes delivery state without overlapping requests and stops on unmount", async () => {
    vi.useFakeTimers();
    let resolvePending!: (value: { records: QueuedInputProjection[] }) => void;
    const port = createPort({
      listQueuedInputs: vi
        .fn()
        .mockResolvedValueOnce({ records: [record("queued", "queued")] })
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolvePending = resolve;
            }),
        )
        .mockResolvedValue({ records: [] }),
    });
    const { result, unmount } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(2);
    await act(async () => {
      resolvePending({ records: [record("queued", "delivered")] });
    });
    expect(result.current.entries).toEqual([]);
    unmount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15000);
    });
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(2);
  });

  it("does not re-list on a plain re-render", async () => {
    const port = createPort();
    const { rerender } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(1);

    rerender();
    await act(async () => undefined);
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(1);
  });

  it("enters the no-capability phase when the host does not own the queue", async () => {
    const port = createPort();
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: false, hasAgent: true }),
    );
    await act(async () => undefined);

    expect(result.current.phase).toBe("no-capability");
    expect(result.current.entries).toEqual([]);
    expect(port.listQueuedInputs).not.toHaveBeenCalled();
  });

  it("reports a disconnected host as an error without falling back to a local list", async () => {
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: null, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);

    expect(result.current.phase).toBe("error");
    expect(result.current.error).toBe("Host disconnected");
    expect(result.current.entries).toEqual([]);
  });

  it("throws on a failed mutation and never retries", async () => {
    const port = createPort({
      editQueuedInput: vi.fn(async () => {
        throw new Error("revision");
      }),
    });
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);
    const listCalls = port.listQueuedInputs.mock.calls.length;

    await expect(result.current.edit("queued-1", 1, { prompt: "next" })).rejects.toThrow(
      "revision",
    );
    expect(port.editQueuedInput).toHaveBeenCalledTimes(1);
    // No hidden retry and no refresh after the failure.
    expect(port.listQueuedInputs.mock.calls.length).toBe(listCalls);
  });

  it("refreshes after a successful mutation", async () => {
    const port = createPort();
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(1);

    await act(async () => {
      await result.current.edit("queued-1", 1, { prompt: "next" });
    });
    expect(port.editQueuedInput).toHaveBeenCalledWith("agent", "queued-1", 1, {
      prompt: "next",
    });
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(2);
  });

  it("reconciles an uncertain item by the SAME id, never a fresh id", async () => {
    const port = createPort({
      listQueuedInputs: vi.fn(async () => ({ records: [record("unknown-1", "unknown")] })),
    });
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);

    await act(async () => {
      await result.current.reconcile("unknown-1");
    });
    expect(port.reconcileQueuedInput).toHaveBeenCalledWith("agent", "unknown-1");
    expect(port.reconcileQueuedInput).toHaveBeenCalledTimes(1);
    expect(port.listQueuedInputs).toHaveBeenCalledTimes(2);
  });

  it("steers by passing the expected turn id and returns the daemon status", async () => {
    const port = createPort({
      listQueuedInputs: vi.fn(async () => ({ records: [record("queued-1", "queued")] })),
      steerQueuedInput: vi.fn(async () => ({
        status: "unavailable" as const,
        expectedTurnId: "turn-9",
      })),
    });
    const { result } = renderHook(() =>
      useDaemonQueuedInput({ client: port, agentId: "agent", enabled: true, hasAgent: true }),
    );
    await act(async () => undefined);

    const status = await result.current.steer("queued-1", "turn-9");
    expect(status).toBe("unavailable");
    expect(port.steerQueuedInput).toHaveBeenCalledWith("agent", "turn-9", "queued-1");
  });

  it("drops stale list responses from a previous host/client (async fence)", async () => {
    let resolveFirst: (value: { records: QueuedInputProjection[] }) => void = () => undefined;
    const firstList = new Promise<{ records: QueuedInputProjection[] }>((resolve) => {
      resolveFirst = resolve;
    });
    const firstPort = createPort({ listQueuedInputs: vi.fn(() => firstList) });
    const secondPort = createPort({
      listQueuedInputs: vi.fn(async () => ({ records: [record("fresh-1", "queued")] })),
    });

    const { result, rerender } = renderHook(
      ({ client }: { client: DaemonQueuedInputPort | null }) =>
        useDaemonQueuedInput({ client, agentId: "agent", enabled: true, hasAgent: true }),
      { initialProps: { client: firstPort } },
    );
    await act(async () => undefined);

    // Host switches before the first list resolves.
    rerender({ client: secondPort });
    await act(async () => undefined);
    expect(result.current.entries.map((entry) => entry.inputId)).toEqual(["fresh-1"]);

    // The stale first response must not overwrite the fresh host's entries.
    await act(async () => {
      resolveFirst({ records: [record("stale-1", "queued")] });
    });
    expect(result.current.entries.map((entry) => entry.inputId)).toEqual(["fresh-1"]);
  });
});
