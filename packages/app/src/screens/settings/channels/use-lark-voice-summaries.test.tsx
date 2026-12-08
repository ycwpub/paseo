/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { LarkVoiceSummaryRecord } from "@getpaseo/protocol/channel/lark/voice-summary-rpc-schemas";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useLarkVoiceSummaries } from "./use-lark-voice-summaries";

const runtime = vi.hoisted(() => ({
  connected: true,
  supported: true,
  client: {
    listLarkVoiceSummaries: vi.fn(),
    getLarkVoiceSummary: vi.fn(),
    cancelLarkVoiceSummary: vi.fn(),
    on: vi.fn(),
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => runtime.supported }));

const initialClient = runtime.client;
const queryClients = new Set<QueryClient>();
const job: LarkVoiceSummaryRecord = {
  actionId: "action",
  status: "summarizing",
  updatedAt: 1,
  errorCategory: null,
  replyMessageId: null,
  source: {
    agentId: "agent",
    invocationId: "inv",
    turnId: "turn",
    carrierId: "carrier",
    botId: "bot",
    appId: "app",
    chatId: "chat",
    sourceMessageId: "source",
    answerMessageId: "answer",
  },
};

function harness() {
  runtime.client = initialClient;
  runtime.connected = true;
  runtime.supported = true;
  runtime.client.listLarkVoiceSummaries.mockResolvedValue({ jobs: [job], error: null });
  runtime.client.getLarkVoiceSummary.mockResolvedValue({ job, error: null });
  runtime.client.cancelLarkVoiceSummary.mockResolvedValue({
    job: { ...job, status: "unknown", updatedAt: 2 },
    error: null,
  });
  runtime.client.on.mockReturnValue(vi.fn());
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, gcTime: Infinity },
      mutations: { retry: false, gcTime: Infinity },
    },
  });
  queryClients.add(queryClient);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}
afterEach(() => {
  cleanup();
  for (const client of queryClients) client.clear();
  queryClients.clear();
  vi.clearAllMocks();
});

describe("useLarkVoiceSummaries", () => {
  it("uses the real ReplicaQuery key and changed subscription, rechecking on reconnect", async () => {
    const h = harness();
    const hook = renderHook(() => useLarkVoiceSummaries("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.jobs).toHaveLength(1));
    const query = h.queryClient
      .getQueryCache()
      .find({ queryKey: ["lark-voice-summaries", "host"] });
    expect(query?.meta).toEqual({
      serverDataPolicy: { class: "replica", pushEvent: "channel.lark.voice_summary.changed" },
    });
    expect(runtime.client.on).toHaveBeenCalledWith(
      "channel.lark.voice_summary.changed",
      expect.any(Function),
    );
    runtime.client.listLarkVoiceSummaries.mockResolvedValue({
      jobs: [{ ...job, status: "delivered", replyMessageId: "reply" }],
      error: null,
    });
    const callback = runtime.client.on.mock.calls[0][1];
    await act(async () => {
      callback({ payload: { job } });
    });
    await waitFor(() => expect(hook.result.current.jobs[0].status).toBe("delivered"));
    runtime.connected = false;
    hook.rerender();
    expect(hook.result.current.connected).toBe(false);
    const before = runtime.client.listLarkVoiceSummaries.mock.calls.length;
    runtime.connected = true;
    hook.rerender();
    await waitFor(() =>
      expect(runtime.client.listLarkVoiceSummaries.mock.calls.length).toBeGreaterThan(before),
    );
    hook.unmount();
    const after = runtime.client.listLarkVoiceSummaries.mock.calls.length;
    await act(async () => callback({ payload: { job } }));
    expect(runtime.client.listLarkVoiceSummaries).toHaveBeenCalledTimes(after);
  });
  it("preserves unknown cancellation facts, prevents duplicate pending actions and keeps old data on failure", async () => {
    const h = harness();
    const hook = renderHook(() => useLarkVoiceSummaries("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.jobs).toHaveLength(1));
    let settle!: (value: unknown) => void;
    runtime.client.cancelLarkVoiceSummary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    let first!: Promise<unknown>;
    act(() => {
      first = hook.result.current.cancel("action");
    });
    await waitFor(() => expect(hook.result.current.isMutating).toBe(true));
    await expect(hook.result.current.cancel("action")).rejects.toThrow("operation_pending");
    await act(async () => {
      settle({ job: { ...job, status: "unknown", updatedAt: 2 }, error: null });
      await first;
    });
    await waitFor(() => expect(hook.result.current.jobs[0].status).toBe("unknown"));
    runtime.client.cancelLarkVoiceSummary.mockResolvedValueOnce({
      job: null,
      error: "not_found_or_forbidden",
    });
    await act(async () => {
      await expect(hook.result.current.cancel("action")).rejects.toThrow("not_found_or_forbidden");
    });
    expect(hook.result.current.jobs[0].status).toBe("unknown");
    await waitFor(() => expect(hook.result.current.error?.message).toBe("not_found_or_forbidden"));
  });
  it("does not query or mutate when unsupported or disconnected", async () => {
    const h = harness();
    runtime.supported = false;
    const hook = renderHook(() => useLarkVoiceSummaries("host"), { wrapper: h.wrapper });
    expect(runtime.client.listLarkVoiceSummaries).not.toHaveBeenCalled();
    await expect(hook.result.current.cancel("action")).rejects.toThrow("capability_unavailable");
    runtime.supported = true;
    runtime.connected = false;
    hook.rerender();
    await expect(hook.result.current.refresh("action")).rejects.toThrow("disconnected");
    expect(runtime.client.getLarkVoiceSummary).not.toHaveBeenCalled();
  });
  it("does not apply an old connection mutation after reconnect", async () => {
    const h = harness();
    const hook = renderHook(() => useLarkVoiceSummaries("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.jobs).toHaveLength(1));
    let settle!: (value: unknown) => void;
    runtime.client.cancelLarkVoiceSummary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    let first!: Promise<unknown>;
    act(() => {
      first = hook.result.current.cancel("action");
    });
    await waitFor(() => expect(hook.result.current.isMutating).toBe(true));
    runtime.connected = false;
    hook.rerender();
    runtime.client.listLarkVoiceSummaries.mockResolvedValue({
      jobs: [{ ...job, status: "delivered", replyMessageId: "reply", updatedAt: 3 }],
      error: null,
    });
    runtime.connected = true;
    hook.rerender();
    await waitFor(() => expect(hook.result.current.jobs[0].status).toBe("delivered"));
    await act(async () => {
      settle({ job: { ...job, status: "cancelled", updatedAt: 4 }, error: null });
      await first;
    });
    expect(hook.result.current.jobs[0].status).toBe("delivered");
    expect(hook.result.current.jobs[0].replyMessageId).toBe("reply");
  });
  it.each(
    ["disconnect", "reconnect", "client-switch"].flatMap((transition) =>
      ["success", "error"].map((outcome) => ({ transition, outcome })),
    ),
  )("keeps settled old $outcome isolated across $transition", async ({ transition, outcome }) => {
    const h = harness();
    const hook = renderHook(() => useLarkVoiceSummaries("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.jobs).toHaveLength(1));
    let settle!: (value: { job: LarkVoiceSummaryRecord | null; error: string | null }) => void;
    runtime.client.cancelLarkVoiceSummary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    let first!: Promise<unknown>;
    act(() => {
      first = hook.result.current.cancel("action");
    });
    // Attach rejection before releasing the controlled response.
    const settled = first.then(
      (value) => ({ value, error: null }),
      (error: Error) => ({ value: null, error }),
    );
    await waitFor(() => expect(hook.result.current.isMutating).toBe(true));
    const delivered: LarkVoiceSummaryRecord = {
      ...job,
      status: "delivered",
      replyMessageId: "reply",
      updatedAt: 3,
    };
    if (transition === "client-switch") {
      runtime.client = {
        listLarkVoiceSummaries: vi.fn().mockResolvedValue({ jobs: [delivered], error: null }),
        getLarkVoiceSummary: vi.fn().mockResolvedValue({ job: delivered, error: null }),
        cancelLarkVoiceSummary: vi.fn(),
        on: vi.fn().mockReturnValue(vi.fn()),
      };
      hook.rerender();
    } else {
      runtime.connected = false;
      hook.rerender();
      if (transition === "reconnect") {
        runtime.client.listLarkVoiceSummaries.mockResolvedValue({
          jobs: [delivered],
          error: null,
        });
        runtime.connected = true;
        hook.rerender();
      } else {
        h.queryClient.setQueryData(["lark-voice-summaries", "host"], [delivered]);
      }
    }
    await waitFor(() => expect(hook.result.current.jobs[0]).toEqual(delivered));
    await act(async () => {
      settle(
        outcome === "success"
          ? { job: { ...job, status: "cancelled", updatedAt: 4 }, error: null }
          : { job: null, error: "old_failure" },
      );
      const result = await settled;
      if (outcome === "error") expect(result.error?.message).toBe("old_failure");
      else expect(result.error).toBeNull();
    });
    await waitFor(() =>
      expect(h.queryClient.getMutationCache().getAll()[0].state.status).toBe(outcome),
    );
    expect(h.queryClient.getQueryData(["lark-voice-summaries", "host"])).toEqual([delivered]);
    await waitFor(() => expect(hook.result.current.isMutating).toBe(false));
    expect(hook.result.current.error).toBeNull();
    if (transition === "client-switch") {
      await act(async () => {
        await hook.result.current.refresh("action");
      });
      expect(runtime.client.getLarkVoiceSummary).toHaveBeenCalledWith("action");
      expect(
        h.queryClient
          .getMutationCache()
          .getAll()
          .map((entry) => entry.state.status),
      ).toEqual([outcome, "success"]);
      expect(h.queryClient.getQueryData(["lark-voice-summaries", "host"])).toEqual([delivered]);
    }
  });
  it("publishes current success and error without changing revision ordering", async () => {
    const h = harness();
    const hook = renderHook(() => useLarkVoiceSummaries("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.jobs).toHaveLength(1));
    await act(async () => {
      await hook.result.current.cancel("action");
    });
    const unknown = { ...job, status: "unknown", updatedAt: 2 };
    expect(h.queryClient.getQueryData(["lark-voice-summaries", "host"])).toEqual([unknown]);
    await act(async () => {
      await hook.result.current.refresh("action");
    });
    expect(h.queryClient.getQueryData(["lark-voice-summaries", "host"])).toEqual([unknown]);
    runtime.client.getLarkVoiceSummary.mockResolvedValueOnce({
      job: null,
      error: "current_failure",
    });
    await act(async () => {
      await expect(hook.result.current.refresh("action")).rejects.toThrow("current_failure");
    });
    await waitFor(() => expect(hook.result.current.error?.message).toBe("current_failure"));
    expect(
      h.queryClient
        .getMutationCache()
        .getAll()
        .map((entry) => entry.state.status),
    ).toEqual(["success", "success", "error"]);
    expect(h.queryClient.getQueryData(["lark-voice-summaries", "host"])).toEqual([unknown]);
  });
});
