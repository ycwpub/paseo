/** @vitest-environment jsdom */
import React, { type ReactNode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  larkCommandsQueryKey,
  useLarkCommands,
  useLarkCommandExecutions,
} from "./use-lark-commands";

const runtime = vi.hoisted(() => ({
  supported: true,
  connected: true,
  client: {
    on: vi.fn(),
    observeEvents: vi.fn(),
    listLarkCommands: vi.fn(),
    createLarkCommand: vi.fn(),
    updateLarkCommand: vi.fn(),
    deleteLarkCommand: vi.fn(),
    listLarkCommandExecutions: vi.fn(),
    pauseLarkCommandExecutions: vi.fn(),
    deleteLarkCommandExecutions: vi.fn(),
  },
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => runtime.client,
  useHostRuntimeIsConnected: () => runtime.connected,
}));
vi.mock("@/runtime/host-features", () => ({ useHostFeature: () => runtime.supported }));
const clients: QueryClient[] = [];
function harness() {
  runtime.connected = true;
  runtime.supported = true;
  runtime.client.listLarkCommands.mockResolvedValue({ configs: [{ id: "first" }], error: null });
  runtime.client.listLarkCommandExecutions.mockResolvedValue({ executions: [], error: null });
  runtime.client.on.mockReturnValue(vi.fn());
  runtime.client.observeEvents.mockImplementation(() => ({
    ready: Promise.resolve(),
    release: vi.fn().mockResolvedValue(undefined),
  }));
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return { queryClient, wrapper };
}
afterEach(() => {
  cleanup();
  clients.splice(0).forEach((c) => c.clear());
  vi.clearAllMocks();
});
describe("Lark command queries", () => {
  it("isolates identity list caches and applies the same filter to authoritative pushes", async () => {
    const h = harness();
    const user = { type: "user" as const, accountId: "account" };
    const bot = { type: "bot" as const, botId: "bot" };
    const configs = [
      { id: "user", identity: user },
      { id: "bot", botId: "bot" },
    ];
    runtime.client.listLarkCommands.mockResolvedValue({ configs, error: null });
    const a = renderHook(() => useLarkCommands("host", user), { wrapper: h.wrapper });
    const b = renderHook(() => useLarkCommands("host", bot), { wrapper: h.wrapper });
    await waitFor(() => expect(a.result.current.configs).toEqual([configs[0]]));
    expect(b.result.current.configs).toEqual([configs[1]]);
    expect(larkCommandsQueryKey("host", user)).not.toEqual(larkCommandsQueryKey("host", bot));
    await act(async () => {
      for (const call of runtime.client.on.mock.calls)
        call[1]({ payload: { configs: [configs[1]] } });
    });
    await waitFor(() => expect(a.result.current.configs).toEqual([]));
    expect(b.result.current.configs).toEqual([configs[1]]);
  });
  it("localizes serialized validation errors and rejected RPCs in mutation and list state", async () => {
    const h = harness();
    const hook = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.configs).toHaveLength(1));
    runtime.client.deleteLarkCommand.mockResolvedValueOnce({
      configs: [],
      error: JSON.stringify([
        { code: "too_big", path: ["name"], maximum: 200, message: "Too big" },
      ]),
    });
    await act(async () => {
      await expect(hook.result.current.remove("first")).rejects.toThrow(
        "配置名称不能超过 200 个字符",
      );
    });
    expect(hook.result.current.error?.message).toBe("配置名称不能超过 200 个字符");
    runtime.client.listLarkCommands.mockRejectedValueOnce(new Error("network failure"));
    await act(async () => {
      await hook.result.current.refresh();
    });
    hook.unmount();
    runtime.client.listLarkCommands.mockRejectedValue(new Error("network failure"));
    const reopened = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    await waitFor(() =>
      expect(reopened.result.current.error?.message).toContain("指令任务操作失败"),
    );
    expect(reopened.result.current.error?.message).not.toContain("network failure");
  });
  it("awaits observation readiness before the initial list and releases on unmount", async () => {
    const h = harness();
    let ready!: () => void;
    const release = vi.fn().mockResolvedValue(undefined);
    runtime.client.observeEvents.mockReturnValueOnce({
      ready: new Promise<void>((resolve) => {
        ready = resolve;
      }),
      release,
    });
    const hook = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    expect(runtime.client.observeEvents).toHaveBeenCalledWith(["channel.lark.command.changed"]);
    expect(runtime.client.on).toHaveBeenCalledWith(
      "channel.lark.command.changed",
      expect.any(Function),
    );
    expect(runtime.client.listLarkCommands).not.toHaveBeenCalled();
    await act(async () => {
      await hook.result.current.refresh();
    });
    expect(runtime.client.listLarkCommands).not.toHaveBeenCalled();
    await act(async () => ready());
    await waitFor(() => expect(hook.result.current.configs).toHaveLength(1));
    hook.unmount();
    expect(release).toHaveBeenCalledOnce();
  });
  it("reports observation failure without reading or mutating and ignores late readiness", async () => {
    const h = harness();
    runtime.client.observeEvents.mockReturnValueOnce({
      ready: Promise.reject(new Error("subscription denied")),
      release: vi.fn().mockResolvedValue(undefined),
    });
    const hook = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    await waitFor(() =>
      expect(hook.result.current.error?.message).toContain("指令任务事件订阅失败"),
    );
    expect(hook.result.current.error?.message).not.toContain("subscription denied");
    expect(runtime.client.listLarkCommands).not.toHaveBeenCalled();
    await expect(hook.result.current.remove("x")).rejects.toThrow("订阅");
    hook.unmount();
    let ready!: () => void;
    const release = vi.fn().mockResolvedValue(undefined);
    runtime.client.observeEvents.mockReturnValueOnce({
      ready: new Promise<void>((resolve) => {
        ready = resolve;
      }),
      release,
    });
    const late = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    late.unmount();
    await act(async () => ready());
    expect(runtime.client.listLarkCommands).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledOnce();
  });
  it("replaces shared replicas including empty pushes and suppresses stale in-flight lists", async () => {
    const h = harness();
    const a = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    const b = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(a.result.current.configs).toHaveLength(1));
    const push = runtime.client.on.mock.calls[0][1];
    let resolve!: (value: unknown) => void;
    runtime.client.listLarkCommands.mockImplementationOnce(
      () =>
        new Promise((r) => {
          resolve = r;
        }),
    );
    let refresh!: Promise<unknown>;
    act(() => {
      refresh = a.result.current.refresh();
    });
    await waitFor(() => expect(resolve).toBeDefined());
    await act(async () => {
      push({ payload: { configs: [] } });
    });
    await waitFor(() => expect(b.result.current.configs).toEqual([]));
    await act(async () => {
      resolve({ configs: [{ id: "stale" }], error: null });
      await refresh;
    });
    expect(a.result.current.configs).toEqual([]);
    expect(h.queryClient.getQueryState(larkCommandsQueryKey("host"))?.data).toEqual([]);
    a.unmount();
    b.unmount();
    await act(async () => push({ payload: { configs: [{ id: "ignored" }] } }));
    expect(h.queryClient.getQueryData(larkCommandsQueryKey("host"))).toEqual([]);
  });
  it("refetches on reconnect and reopen, cleans subscriptions, guards old mutations", async () => {
    const h = harness();
    const hook = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(hook.result.current.configs).toHaveLength(1));
    let settle!: (value: unknown) => void;
    runtime.client.deleteLarkCommand.mockImplementationOnce(
      () =>
        new Promise((r) => {
          settle = r;
        }),
    );
    let pending!: Promise<unknown>;
    act(() => {
      pending = hook.result.current.remove("first");
    });
    runtime.connected = false;
    hook.rerender();
    runtime.client.listLarkCommands.mockResolvedValue({ configs: [{ id: "new" }], error: null });
    runtime.connected = true;
    hook.rerender();
    await waitFor(() => expect(hook.result.current.configs[0]?.id).toBe("new"));
    await act(async () => {
      settle({ configs: [], error: null });
      await pending;
    });
    expect(hook.result.current.configs[0]?.id).toBe("new");
    const unsubscribe = runtime.client.on.mock.results[0].value;
    hook.unmount();
    expect(unsubscribe).toHaveBeenCalled();
    runtime.client.listLarkCommands.mockResolvedValue({ configs: [], error: null });
    const reopened = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    await waitFor(() => expect(reopened.result.current.configs).toEqual([]));
  });
  it("never queries or falls back on old daemon and disconnected hosts", async () => {
    const h = harness();
    runtime.supported = false;
    const hook = renderHook(() => useLarkCommands("host"), { wrapper: h.wrapper });
    expect(runtime.client.listLarkCommands).not.toHaveBeenCalled();
    await expect(hook.result.current.remove("x")).rejects.toThrow("升级");
    runtime.supported = true;
    runtime.connected = false;
    hook.rerender();
    await expect(hook.result.current.remove("x")).rejects.toThrow("连接");
    expect(runtime.client.deleteLarkCommand).not.toHaveBeenCalled();
  });
  it("uses scoped execution methods and replaces empty mutation results", async () => {
    const h = harness();
    runtime.client.listLarkCommandExecutions.mockResolvedValue({
      executions: [{ id: "task", configId: "config" }],
      error: null,
    });
    runtime.client.pauseLarkCommandExecutions.mockResolvedValue({
      executions: [{ id: "task", status: "paused" }],
      error: null,
    });
    runtime.client.deleteLarkCommandExecutions.mockResolvedValue({ executions: [], error: null });
    const hook = renderHook(() => useLarkCommandExecutions("host", "config"), {
      wrapper: h.wrapper,
    });
    await waitFor(() => expect(hook.result.current.executions).toHaveLength(1));
    expect(runtime.client.listLarkCommandExecutions).toHaveBeenCalledWith({
      configId: "config",
      signal: expect.any(AbortSignal),
    });
    await act(async () => {
      await hook.result.current.pause(["task"]);
    });
    expect(runtime.client.pauseLarkCommandExecutions).toHaveBeenCalledWith(["task"], {
      configId: "config",
    });
    await waitFor(() => expect(hook.result.current.executions[0]?.status).toBe("paused"));
    await act(async () => {
      await hook.result.current.remove(["task"]);
    });
    await waitFor(() => expect(hook.result.current.executions).toEqual([]));
  });
});
