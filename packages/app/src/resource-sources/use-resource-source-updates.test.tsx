/**
 * @vitest-environment jsdom
 */
import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  PluginMarketplaceSummary,
  PluginSummary,
  PluginUpdatePreview,
} from "@getpaseo/protocol/messages";
import { pluginsQueryKey } from "@/data/plugin";
import {
  RESOURCE_SOURCE_CHECK_INTERVAL_MS,
  useResourceSourceUpdates,
} from "./use-resource-source-updates";

(globalThis as typeof globalThis & { React: typeof React }).React = React;

const mocks = vi.hoisted(() => ({
  client: {
    listUnifiedPlugins: vi.fn(),
    previewPluginUpdates: vi.fn(),
    applyPluginUpdates: vi.fn(),
    installPlugin: vi.fn(),
  },
  queryClient: { setQueryData: vi.fn(), invalidateQueries: vi.fn() },
  toast: { show: vi.fn(), error: vi.fn() },
  store: {
    selections: {} as Record<string, string>,
    lastCheckedAt: {} as Record<string, number>,
    setSelection: vi.fn(),
    setLastCheckedAt: vi.fn(),
  },
  features: { pluginManagement: true, pluginSourceUpdates: true } as Record<string, boolean>,
  plugins: [] as PluginSummary[],
  marketplaces: [] as PluginMarketplaceSummary[],
  previews: [] as PluginUpdatePreview[],
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: (_serverId: string, feature: string) => mocks.features[feature] ?? false,
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeClient: () => mocks.client,
  useHostRuntimeIsConnected: () => true,
}));
vi.mock("@/hooks/use-plugins", () => ({
  usePlugins: () => ({ plugins: mocks.plugins, marketplaces: mocks.marketplaces }),
}));
vi.mock("@/plugins/gallery/queries", () => ({
  usePluginUpdates: () => ({ data: mocks.previews }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQueryClient: () => mocks.queryClient,
}));
vi.mock("@/contexts/toast-api-context", () => ({
  useToast: () => mocks.toast,
}));
vi.mock("./store", () => ({
  resourceSourceSelectionKey: (serverId: string, kind: string) => `${serverId}:${kind}`,
  useResourceSourceStore: (
    selector: (state: {
      selections: Record<string, string>;
      lastCheckedAt: Record<string, number>;
      setSelection: typeof mocks.store.setSelection;
      setLastCheckedAt: typeof mocks.store.setLastCheckedAt;
    }) => unknown,
  ) => selector(mocks.store),
}));

const managedPreview: PluginUpdatePreview = {
  id: "demo",
  outcome: "update",
  current: {
    identity: { kind: "git", remote: "https://example.com/demo.git", pluginPath: "." },
    currentRevision: "a".repeat(40),
  },
  target: { kind: "git", commit: "b".repeat(40) },
  links: [],
  proposal: {
    id: "demo",
    expected: {
      identity: { kind: "git", remote: "https://example.com/demo.git", pluginPath: "." },
      installationRoot: "/tmp/demo",
      revision: "a".repeat(40),
    },
    target: { kind: "git", commit: "b".repeat(40) },
  },
};

const managedPlugin: PluginSummary = {
  id: "installed:demo",
  pluginId: "demo",
  name: "demo",
  displayName: "Demo",
  version: "1.0.0",
  description: "",
  keywords: [],
  sourceType: "local",
  installed: true,
  enabled: true,
  installable: true,
  updateAvailable: false,
  skills: ["deploy"],
  mcpServers: [],
  httpServices: [],
  apps: [],
  unsupportedComponents: [],
  warnings: [],
};

const marketplacePlugin: PluginSummary = {
  ...managedPlugin,
  id: "marketplace-abc:market",
  pluginId: "market",
  name: "market",
  displayName: "Market",
  marketplaceId: "marketplace-abc",
  version: "2.0.0",
  updateAvailable: true,
  skills: ["review"],
};

beforeEach(() => {
  mocks.features = { pluginManagement: true, pluginSourceUpdates: true };
  mocks.store.selections = { "host-a:skills": "plugin-registry" };
  mocks.store.lastCheckedAt = { "host-a:skills": Date.now() };
  mocks.store.setSelection.mockReset();
  mocks.store.setLastCheckedAt.mockReset();
  mocks.plugins = [managedPlugin, marketplacePlugin];
  mocks.marketplaces = [];
  mocks.previews = [managedPreview];
  mocks.client.listUnifiedPlugins.mockReset().mockResolvedValue({
    plugins: mocks.plugins,
    marketplaces: mocks.marketplaces,
    error: null,
  });
  mocks.client.previewPluginUpdates.mockReset().mockResolvedValue(mocks.previews);
  mocks.client.applyPluginUpdates.mockReset().mockResolvedValue([
    {
      id: "demo",
      outcome: "updated",
      plugin: { id: "demo", path: "/tmp/demo", enabled: true, status: "running" },
    },
  ]);
  mocks.client.installPlugin.mockReset().mockResolvedValue({
    plugin: marketplacePlugin,
    state: { plugins: mocks.plugins, marketplaces: mocks.marketplaces },
    error: null,
  });
  mocks.queryClient.setQueryData.mockReset();
  mocks.queryClient.invalidateQueries.mockReset().mockResolvedValue(undefined);
  mocks.toast.show.mockReset();
  mocks.toast.error.mockReset();
});

afterEach(cleanup);

describe("useResourceSourceUpdates", () => {
  it("resolves pending updates for the selected source", () => {
    const { result } = renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    expect(result.current.items).toHaveLength(1);
    expect(result.current.items[0]).toMatchObject({
      pluginId: "demo",
      resourceName: "deploy",
      targetKind: "managed",
    });
    expect(result.current.sourceOptions).toEqual([
      { value: "plugin-registry", label: "Plugin registry (default)" },
    ]);
  });

  it("checks the source, caches the results, and records the check time", async () => {
    const { result } = renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    await act(async () => {
      await result.current.checkNow();
    });
    expect(mocks.client.listUnifiedPlugins).toHaveBeenCalledWith({ refresh: true });
    expect(mocks.client.previewPluginUpdates).toHaveBeenCalledTimes(1);
    expect(mocks.queryClient.setQueryData).toHaveBeenCalledWith(
      pluginsQueryKey("host-a"),
      expect.objectContaining({ plugins: mocks.plugins }),
    );
    expect(mocks.store.setLastCheckedAt).toHaveBeenCalledWith("host-a:skills", expect.any(Number));
    expect(result.current.error).toBeNull();
  });

  it("updates managed plugins through applyPluginUpdates and reports success", async () => {
    const { result } = renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    await act(async () => {
      await result.current.updateAll();
    });
    expect(mocks.client.applyPluginUpdates).toHaveBeenCalledWith([managedPreview.proposal]);
    expect(mocks.client.installPlugin).not.toHaveBeenCalled();
    expect(mocks.queryClient.invalidateQueries).toHaveBeenCalledWith({
      queryKey: pluginsQueryKey("host-a"),
    });
    expect(mocks.toast.show).toHaveBeenCalledWith("Updated Demo", { variant: "success" });
    expect(result.current.updating).toBe(false);
  });

  it("updates marketplace plugins through the marketplace install source", async () => {
    mocks.store.selections = { "host-a:skills": "plugin-marketplace:marketplace-abc" };
    const { result } = renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    expect(result.current.items[0]).toMatchObject({
      pluginId: "market",
      resourceName: "review",
      targetKind: "marketplace",
      marketplaceEntryName: "market",
    });
    await act(async () => {
      await result.current.updateAll();
    });
    expect(mocks.client.installPlugin).toHaveBeenCalledWith({
      type: "marketplace",
      marketplaceId: "marketplace-abc",
      pluginName: "market",
    });
    expect(mocks.client.applyPluginUpdates).not.toHaveBeenCalled();
    expect(mocks.toast.show).toHaveBeenCalledWith("Updated Market", { variant: "success" });
  });

  it("shows an error when the update fails", async () => {
    mocks.client.applyPluginUpdates.mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    await act(async () => {
      await result.current.updateAll();
    });
    expect(result.current.error).toBe("network down");
    expect(mocks.toast.error).toHaveBeenCalledWith("Update failed: network down");
  });

  it("runs an initial check when the stored check time is stale", async () => {
    mocks.store.lastCheckedAt = {
      "host-a:skills": Date.now() - RESOURCE_SOURCE_CHECK_INTERVAL_MS - 1_000,
    };
    renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    await waitFor(() => {
      expect(mocks.client.listUnifiedPlugins).toHaveBeenCalledWith({ refresh: true });
    });
    expect(mocks.store.setLastCheckedAt).toHaveBeenCalled();
  });

  it("stays idle when plugin management is unsupported", async () => {
    mocks.features.pluginManagement = false;
    const { result } = renderHook(() => useResourceSourceUpdates("host-a", "skills"));
    await act(async () => {
      await result.current.checkNow();
    });
    expect(result.current.enabled).toBe(false);
    expect(mocks.client.listUnifiedPlugins).not.toHaveBeenCalled();
  });
});
