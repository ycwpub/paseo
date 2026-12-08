/**
 * @vitest-environment jsdom
 */
import React, { type PropsWithChildren } from "react";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useModelApi } from "./use-model-api";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const hosts = vi.hoisted(
  () =>
    new Map<
      string,
      {
        connected: boolean;
        supported: boolean;
        client: {
          getModelApiStatus: ReturnType<typeof vi.fn>;
          listModelApiInvocations: ReturnType<typeof vi.fn>;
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
    expect(feature).toBe("modelApi");
    return hosts.get(serverId)?.supported ?? false;
  },
}));

const statusView = {
  provider: "mir",
  providerSupported: true,
  grantAliases: ["default"],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 4,
  defaultDeadlineMs: 300_000,
  clientTokenSet: true,
};

function setupHost(serverId: string, enabled = true) {
  const host = {
    connected: true,
    supported: true,
    client: {
      getModelApiStatus: vi.fn().mockResolvedValue({
        requestId: serverId,
        enabled,
        view: enabled ? statusView : null,
      }),
      listModelApiInvocations: vi.fn().mockResolvedValue({ requestId: serverId, invocations: [] }),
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

describe("useModelApi", () => {
  it("未启用（status.enabled=false）返回 disabled 视图", async () => {
    setupHost("host-a", false);
    const { result } = renderHook(() => useModelApi("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("disabled"));
  });

  it("启用返回脱敏状态与调用列表", async () => {
    setupHost("host-a");
    const { result } = renderHook(() => useModelApi("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    if (result.current.view.kind !== "ready") throw new Error("unreachable");
    expect(result.current.view.status.provider).toBe("mir");
    expect(result.current.view.invocations).toEqual([]);
  });

  it("不支持或离线时无 RPC 调用", async () => {
    const unsupported = setupHost("old");
    unsupported.supported = false;
    const offline = setupHost("offline");
    offline.connected = false;
    const { result, rerender } = renderHook(({ serverId }) => useModelApi(serverId), {
      initialProps: { serverId: "old" },
      wrapper: QueryWrapper,
    });
    expect(result.current.view.kind).toBe("unsupported");
    rerender({ serverId: "offline" });
    expect(result.current.view.kind).toBe("offline");
    expect(unsupported.client.getModelApiStatus).not.toHaveBeenCalled();
    expect(offline.client.getModelApiStatus).not.toHaveBeenCalled();
  });

  it("请求失败暴露 error 视图", async () => {
    const host = setupHost("host-a");
    host.client.getModelApiStatus.mockRejectedValue(new Error("read-failed"));
    const { result } = renderHook(() => useModelApi("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("error"));
    if (result.current.view.kind !== "error") throw new Error("unreachable");
    expect(result.current.view.message).toBe("read-failed");
  });
});
