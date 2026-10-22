/**
 * @vitest-environment jsdom
 */
import React, { type PropsWithChildren } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useToolCatalog } from "./use-tool-catalog";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const hosts = vi.hoisted(
  () =>
    new Map<
      string,
      {
        connected: boolean;
        supported: boolean;
        client: { listCliTools: ReturnType<typeof vi.fn> };
      }
    >(),
);

vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: (serverId: string) => hosts.get(serverId)?.client ?? null,
  useHostRuntimeIsConnected: (serverId: string) => hosts.get(serverId)?.connected ?? false,
}));
vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (serverId: string, feature: string) => {
    expect(feature).toBe("cliToolCatalog");
    return hosts.get(serverId)?.supported ?? false;
  },
}));

const catalog = (id: string, configError: string | null = null) => ({
  requestId: id,
  tools: [
    {
      id,
      name: id,
      description: "Tool description",
      source: "builtin" as const,
      command: `paseo tool ${id}`,
      usage: `paseo tool ${id} /repo`,
      requirements: ["Git"],
    },
  ],
  configPath: `/hosts/${id}/tools.json`,
  configError,
  error: null,
});

function setupHost(serverId: string, payload = catalog(serverId)) {
  const host = {
    connected: true,
    supported: true,
    client: { listCliTools: vi.fn().mockResolvedValue(payload) },
  };
  hosts.set(serverId, host);
  return host;
}

function QueryWrapper({ children }: PropsWithChildren) {
  const [client] = React.useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 0 } },
      }),
  );
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

afterEach(() => {
  cleanup();
  hosts.clear();
});

describe("useToolCatalog", () => {
  it("keeps a loaded Host catalog usable after a failed refresh", async () => {
    const host = setupHost("host-a");
    const { result } = renderHook(() => useToolCatalog("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    host.client.listCliTools.mockRejectedValue(new Error("Refresh timed out"));
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.error).toBe("Refresh timed out"));
    expect(result.current.status).toBe("ready");
    expect(result.current.tools[0].id).toBe("host-a");
    expect(result.current.configPath).toBe("/hosts/host-a/tools.json");
  });
  it("preserves tools and the Host config path when custom configuration is invalid", async () => {
    setupHost("host-a", catalog("sync", "Invalid tools.json"));
    const { result } = renderHook(() => useToolCatalog("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.status).toBe("ready"));
    expect(result.current.tools.map((tool) => tool.id)).toEqual(["sync"]);
    expect(result.current.configError).toBe("Invalid tools.json");
    expect(result.current.configPath).toBe("/hosts/sync/tools.json");
  });

  it("does not request an offline or unsupported Host, including manual refresh", async () => {
    const offline = setupHost("offline");
    offline.connected = false;
    const unsupported = setupHost("old");
    unsupported.supported = false;
    const { result, rerender } = renderHook(({ serverId }) => useToolCatalog(serverId), {
      initialProps: { serverId: "offline" },
      wrapper: QueryWrapper,
    });
    expect(result.current.status).toBe("offline");
    await act(async () => {
      await result.current.refresh();
    });
    expect(offline.client.listCliTools).not.toHaveBeenCalled();
    rerender({ serverId: "old" });
    expect(result.current.status).toBe("unsupported");
    await act(async () => {
      await result.current.refresh();
    });
    expect(unsupported.client.listCliTools).not.toHaveBeenCalled();
  });

  it("never shows another Host's tools while its own request is pending", async () => {
    setupHost("host-a");
    const hostB = setupHost("host-b");
    let resolveB!: (payload: ReturnType<typeof catalog>) => void;
    hostB.client.listCliTools.mockReturnValue(
      new Promise((resolve) => {
        resolveB = resolve;
      }),
    );
    const { result, rerender } = renderHook(({ serverId }) => useToolCatalog(serverId), {
      initialProps: { serverId: "host-a" },
      wrapper: QueryWrapper,
    });
    await waitFor(() => expect(result.current.tools[0]?.id).toBe("host-a"));
    rerender({ serverId: "host-b" });
    expect(result.current.tools).toEqual([]);
    expect(result.current.configPath).toBeNull();
    await waitFor(() => expect(hostB.client.listCliTools).toHaveBeenCalledOnce());
    await act(async () => {
      resolveB(catalog("host-b"));
    });
    await waitFor(() => expect(result.current.tools[0]?.id).toBe("host-b"));
  });

  it("refreshes from the current Host without reusing a previous response", async () => {
    const host = setupHost("host-a", catalog("before"));
    const { result } = renderHook(() => useToolCatalog("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.tools[0]?.id).toBe("before"));
    host.client.listCliTools.mockResolvedValue(catalog("after"));
    await act(async () => {
      await result.current.refresh();
    });
    await waitFor(() => expect(result.current.tools[0]?.id).toBe("after"));
  });

  it("reports request errors separately from configuration errors", async () => {
    const host = setupHost("host-a");
    host.client.listCliTools.mockResolvedValue({ ...catalog("host-a"), error: "Read failed" });
    const { result } = renderHook(() => useToolCatalog("host-a"), { wrapper: QueryWrapper });
    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.error).toBe("Read failed");
    expect(result.current.configError).toBeNull();
    expect(result.current.tools).toEqual([]);
  });
});
