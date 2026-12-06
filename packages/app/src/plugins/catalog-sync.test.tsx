/**
 * @vitest-environment jsdom
 */
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import appPackage from "../../package.json";

vi.hoisted(async () => {
  const { indexedDB, IDBKeyRange } = await import("fake-indexeddb");
  Object.assign(globalThis, { indexedDB, IDBKeyRange });
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    get: () => window.localStorage,
  });
});

const connection = vi.hoisted(() => ({ connected: true, supported: true }));
const audio = vi.hoisted(() => ({ play: async () => 0 }));

vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/runtime/host-runtime")>()),
  useHostRuntimeIsConnected: () => connection.connected,
}));

vi.mock("@/runtime/host-features", () => ({
  useHostFeature: () => false,
  useHostFeatureAvailability: () => connection.supported,
}));

vi.mock("@/contexts/voice-context", () => ({
  useVoiceAudioEngineOptional: () => audio,
}));

import { PluginCatalogSync } from "./catalog-sync";
import { pluginExecutionApprovals } from "./execution-approval";
import { pluginRegistry } from "./registry";

function bundle(): string {
  return `(function() { return { default: function(plugin) {
    plugin.addSurface("main", function() { return null; });
    return function() { globalThis.__catalogSyncCleanups = (globalThis.__catalogSyncCleanups || 0) + 1; };
  } }; })`;
}

const release = vi.fn(async () => {});

class CatalogClient extends DaemonClient {
  fetches = 0;

  constructor() {
    super({ url: "ws://unused.test", clientId: "catalog-sync-component-test" });
  }

  override async getPluginCatalog() {
    this.fetches++;
    return [
      {
        id: "example",
        requirements: { paseo: `>=${appPackage.version}` },
        clientBundle: bundle(),
      },
    ];
  }

  override observeEvents(): ReturnType<DaemonClient["observeEvents"]> {
    const snapshot = { requestId: "events", subscriptionId: "catalog" };
    return {
      subscriptionId: snapshot.subscriptionId,
      ready: Promise.resolve(snapshot),
      subscribe: (observer) => {
        observer.snapshot(snapshot);
        return () => {};
      },
      release,
    };
  }
}

describe("PluginCatalogSync", () => {
  let container: HTMLElement;
  let root: Root;
  let catalogClient: CatalogClient;
  let queryClient: QueryClient;

  beforeEach(async () => {
    vi.stubGlobal("React", React);
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    connection.connected = true;
    connection.supported = true;
    release.mockClear();
    catalogClient = new CatalogClient();
    queryClient = new QueryClient();
    await pluginExecutionApprovals.load();
    pluginExecutionApprovals.setDecision("host-a", "example", "approved");
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    pluginRegistry.removeHost("host-a");
    pluginExecutionApprovals.clearHost("host-a");
    queryClient.clear();
    container.remove();
    Reflect.deleteProperty(globalThis, "__catalogSyncCleanups");
    vi.unstubAllGlobals();
  });

  async function renderSync(): Promise<void> {
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <PluginCatalogSync serverId="host-a" client={catalogClient} />
        </QueryClientProvider>,
      );
      await Promise.resolve();
    });
  }

  it("retains the installation across reconnect and disposes it once on unmount", async () => {
    await renderSync();
    await expect.poll(() => pluginRegistry.getSnapshot()).toHaveLength(1);
    const first = pluginRegistry.getSnapshot()[0];
    expect(first?.id).toBe("example");
    first?.queryClient.setQueryData(["owned"], "state");

    connection.connected = false;
    await renderSync();

    expect(Reflect.get(globalThis, "__catalogSyncCleanups")).toBeUndefined();
    expect(first?.queryClient.getQueryData(["owned"])).toBe("state");
    expect(first?.lifetime.signal.aborted).toBe(false);
    expect(pluginRegistry.getSnapshot()[0]?.lifetime).toBe(first?.lifetime);
    expect(release).toHaveBeenCalledTimes(1);

    connection.connected = true;
    await renderSync();
    await expect.poll(() => catalogClient.fetches).toBe(2);
    expect(pluginRegistry.getSnapshot()).toHaveLength(1);
    expect(pluginRegistry.getSnapshot()[0]?.lifetime).toBe(first?.lifetime);
    expect(first?.queryClient.getQueryData(["owned"])).toBe("state");

    act(() => root.unmount());
    root = createRoot(container);

    await expect.poll(() => Reflect.get(globalThis, "__catalogSyncCleanups")).toBe(1);
    expect(first?.lifetime.signal.aborted).toBe(true);
    expect(first?.queryClient.getQueryCache().getAll()).toEqual([]);
    expect(pluginRegistry.getSnapshot()).toEqual([]);
    expect(release).toHaveBeenCalledTimes(2);
  });
});
