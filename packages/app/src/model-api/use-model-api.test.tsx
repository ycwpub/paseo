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
          getModelApiConfig: ReturnType<typeof vi.fn>;
          saveModelApiConfig: ReturnType<typeof vi.fn>;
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
  provider: "claude",
  providerSupported: true,
  grantAliases: ["default"],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 4,
  defaultDeadlineMs: 300_000,
  clientTokenSet: true,
};

const configView = {
  enabled: true,
  provider: "claude",
  grants: [{ alias: "default", model: "claude-sonnet-4-5" }],
  maxBodyBytes: 1_000_000,
  maxConcurrency: 4,
  defaultDeadlineMs: 300_000,
  clientTokenSet: true,
  providerSupported: true,
};

function setupHost(serverId: string, enabled = true) {
  const host = {
    connected: true,
    supported: true,
    client: {
      getModelApiStatus: vi.fn().mockResolvedValue({
        requestId: serverId,
        enabled,
        view: statusView,
      }),
      listModelApiInvocations: vi.fn().mockResolvedValue({ requestId: serverId, invocations: [] }),
      getModelApiConfig: vi.fn().mockResolvedValue({
        requestId: serverId,
        config: { ...configView, enabled },
      }),
      saveModelApiConfig: vi.fn().mockImplementation(async (config) => ({
        requestId: serverId,
        config: { ...configView, ...config, clientTokenSet: true, providerSupported: true },
        error: null,
      })),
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
  it("未启用（status.enabled=false）返回 disabled 视图，但仍加载配置", async () => {
    setupHost("host-a", false);
    const { result } = renderHook(() => useModelApi("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("disabled"));
    await waitFor(() => expect(result.current.configReady).toBe(true));
    expect(result.current.config?.enabled).toBe(false);
  });

  it("启用返回脱敏状态、配置与调用列表", async () => {
    setupHost("host-a");
    const { result } = renderHook(() => useModelApi("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.view.kind).toBe("ready"));
    if (result.current.view.kind !== "ready") throw new Error("unreachable");
    expect(result.current.view.status.provider).toBe("claude");
    expect(result.current.view.invocations).toEqual([]);
    await waitFor(() => expect(result.current.config?.provider).toBe("claude"));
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

  it("saveConfig 调用 RPC 并刷新状态、配置与调用列表", async () => {
    const host = setupHost("host-a", false);
    const { result } = renderHook(() => useModelApi("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.configReady).toBe(true));
    const next = {
      enabled: true,
      provider: "codex",
      grants: [{ alias: "gpt", model: "gpt-5-codex" }],
      maxBodyBytes: 2_000_000,
      maxConcurrency: 8,
      defaultDeadlineMs: 60_000,
    };
    const saved = await result.current.saveConfig(next, "new-token");
    expect(host.client.saveModelApiConfig).toHaveBeenCalledWith(next, "new-token");
    expect(saved.error).toBeNull();
    expect(host.client.getModelApiStatus).toHaveBeenCalledTimes(2);
    expect(host.client.getModelApiConfig).toHaveBeenCalledTimes(2);
    expect(host.client.listModelApiInvocations).toHaveBeenCalledTimes(2);
  });
});
