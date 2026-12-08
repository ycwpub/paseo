/**
 * @vitest-environment jsdom
 */
import React, { type PropsWithChildren } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useExternalSession } from "./use-external-session";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const hosts = vi.hoisted(
  () =>
    new Map<
      string,
      {
        connected: boolean;
        supported: boolean;
        client: {
          discoverExternalSessions: ReturnType<typeof vi.fn>;
          listExternalSessionBindings: ReturnType<typeof vi.fn>;
          attachExternalSession: ReturnType<typeof vi.fn>;
          sendExternalSessionInput: ReturnType<typeof vi.fn>;
          detachExternalSession: ReturnType<typeof vi.fn>;
        };
      }
    >(),
);

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => hosts.get(serverId)?.client ?? null,
  useHostRuntimeIsConnected: (serverId: string) => hosts.get(serverId)?.connected ?? false,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string, feature: string) => {
    expect(feature).toBe("externalSession");
    return hosts.get(serverId)?.supported ?? false;
  },
}));

const identity = {
  pid: 1001,
  startTime: 1_000_000,
  executable: "claude",
  uid: 501,
  sourceEndpoint: "/dev/ttys001",
  nativeSession: "sess-a",
};

const binding = {
  bindingId: "b-1",
  ...identity,
  exclusiveLease: true,
  shared: false,
  generation: 1,
  cursor: 0,
  maxCursor: 10_000,
  leasedUntil: 2_000_000,
  attachedAt: 1_000_000,
};

function setupHost(serverId: string) {
  const host = {
    connected: true,
    supported: true,
    client: {
      discoverExternalSessions: vi.fn().mockResolvedValue({
        requestId: serverId,
        sessions: [{ identity, exclusiveLease: true, shared: false }],
      }),
      listExternalSessionBindings: vi.fn().mockResolvedValue({
        requestId: serverId,
        bindings: [binding],
      }),
      attachExternalSession: vi.fn().mockResolvedValue({
        requestId: serverId,
        outcome: { ok: true, binding },
      }),
      sendExternalSessionInput: vi.fn().mockResolvedValue({
        requestId: serverId,
        outcome: { ok: true, binding: { ...binding, generation: 2, cursor: 1 } },
      }),
      detachExternalSession: vi.fn().mockResolvedValue({ requestId: serverId, detached: true }),
    },
  };
  hosts.set(serverId, host);
  return host;
}

function QueryWrapper({ children }: PropsWithChildren) {
  const [client] = React.useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
  hosts.clear();
  vi.clearAllMocks();
});

describe("useExternalSession", () => {
  it("discover/list 返回 ready 视图与脱敏数据", async () => {
    setupHost("host-a");
    const { result } = renderHook(() => useExternalSession("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    if (result.current.view.kind !== "ready") throw new Error("unreachable");
    expect(result.current.view.sessions).toHaveLength(1);
    expect(result.current.view.bindings).toHaveLength(1);
  });

  it("不支持或离线时无 RPC 调用", async () => {
    const unsupported = setupHost("old");
    unsupported.supported = false;
    const offline = setupHost("offline");
    offline.connected = false;
    const { result, rerender } = renderHook(({ serverId }) => useExternalSession(serverId), {
      initialProps: { serverId: "old" },
      wrapper: QueryWrapper,
    });
    expect(result.current.view.kind).toBe("unsupported");
    rerender({ serverId: "offline" });
    expect(result.current.view.kind).toBe("offline");
    expect(unsupported.client.discoverExternalSessions).not.toHaveBeenCalled();
    expect(offline.client.discoverExternalSessions).not.toHaveBeenCalled();
  });

  it("attach 调用 daemon RPC 并刷新绑定", async () => {
    const host = setupHost("host-a");
    const { result } = renderHook(() => useExternalSession("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    await result.current.attach({ identity, exclusiveLease: true, requireIsolation: false });
    await waitFor(() => expect(host.client.attachExternalSession).toHaveBeenCalledTimes(1));
  });

  it("detach 调用 daemon RPC", async () => {
    const host = setupHost("host-a");
    const { result } = renderHook(() => useExternalSession("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    await result.current.detach("b-1");
    await waitFor(() => expect(host.client.detachExternalSession).toHaveBeenCalledWith("b-1"));
  });

  it("send 从绑定推导 generation/cursor/snapshot 后调用 daemon RPC", async () => {
    const host = setupHost("host-a");
    const { result } = renderHook(() => useExternalSession("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    const outcome = await result.current.send({ bindingId: "b-1", input: "ls" });
    expect(outcome).toEqual({ ok: true, binding: { ...binding, generation: 2, cursor: 1 } });
    await waitFor(() => expect(host.client.sendExternalSessionInput).toHaveBeenCalledTimes(1));
    expect(host.client.sendExternalSessionInput).toHaveBeenCalledWith({
      bindingId: "b-1",
      input: "ls",
      expectedGeneration: 1,
      expectedCursor: 0,
      snapshot: identity,
    });
  });

  it("send 绑定不存在时返回 not-found", async () => {
    setupHost("host-a");
    const { result } = renderHook(() => useExternalSession("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    const outcome = await result.current.send({ bindingId: "missing", input: "ls" });
    expect(outcome).toEqual({ ok: false, reason: "not-found" });
  });

  it("请求失败暴露 error 视图", async () => {
    const host = setupHost("host-a");
    host.client.discoverExternalSessions.mockRejectedValue(new Error("read-failed"));
    const { result } = renderHook(() => useExternalSession("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("error"));
    if (result.current.view.kind !== "error") throw new Error("unreachable");
    expect(result.current.view.message).toBe("read-failed");
  });
});
