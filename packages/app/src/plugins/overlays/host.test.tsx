/** @vitest-environment jsdom */
import React, { useCallback, useEffect, useState } from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import { defineRpc } from "@getpaseo/plugin";
import { useRpc, type PluginOverlayProps } from "@getpaseo/plugin/client";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient } from "@tanstack/react-query";
import { z } from "zod";
import type { InstalledPlugin } from "../types";
import { PluginOverlays } from "./index";

const state = vi.hoisted(() => ({
  plugins: [] as InstalledPlugin[],
  compact: false,
  label: "Host A",
  openAgent: vi.fn(),
  openScreen: vi.fn(),
  mounts: vi.fn(),
  unmounts: vi.fn(),
}));
vi.mock("../registry", () => ({ useInstalledPlugins: () => state.plugins }));
vi.mock("../host-navigation", () => ({
  usePluginHostNavigation: (serverId: string) => ({
    openAgent: (input: unknown) => state.openAgent(serverId, input),
  }),
}));
vi.mock("../navigation", () => ({
  usePluginOpenScreen: (plugin: InstalledPlugin) => (input: unknown) =>
    state.openScreen(plugin.serverId, input),
}));
vi.mock("@/constants/layout", () => ({ useIsCompactFormFactor: () => state.compact }));
vi.mock("@/runtime/host-runtime", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useHosts: () => [{ serverId: "host-a", label: state.label }],
}));

const rpc = defineRpc({ name: "pet.status", input: z.object({}), output: z.string() });
function Pet({ host, theme, layout, navigation, openScreen }: PluginOverlayProps) {
  const [count, setCount] = useState(0);
  const status = useRpc(rpc);
  useEffect(() => {
    state.mounts(host.id);
    return () => {
      state.unmounts(host.id);
    };
  }, [host.id]);
  const increment = useCallback(() => setCount((value) => value + 1), []);
  const openAgent = useCallback(() => navigation?.openAgent({ agentId: "main" }), [navigation]);
  const openPets = useCallback(() => openScreen({ screenId: "pets" }), [openScreen]);
  const fetchStatus = useCallback(() => {
    void status({});
  }, [status]);
  return (
    <div data-testid={`pet-${host.id}`}>
      <span>
        {host.label}:{theme.colors.foreground}:{String(layout.compact)}:{layout.platform}
      </span>
      <button type="button" onClick={increment}>
        count {host.id}: {count}
      </button>
      <button type="button" onClick={openAgent}>
        agent {host.id}
      </button>
      <button type="button" onClick={openPets}>
        screen {host.id}
      </button>
      <button type="button" onClick={fetchStatus}>
        rpc {host.id}
      </button>
    </div>
  );
}
function installation(serverId = "host-a"): InstalledPlugin {
  return {
    id: "pet",
    serverId,
    lifetime: new AbortController(),
    locale: "en",
    clientBundle: "bundle",
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: "overlay-test",
        reconnect: { enabled: false },
      }),
    ),
    invoke: vi.fn(async () => "ready"),
    subscribe: () => {
      throw new Error("Unused subscription");
    },
    queryClient: new QueryClient(),
    cleanup: () => {},
    overlays: [{ id: "pet", Component: Pet }],
    surfaces: [],
    settingsScreens: [],
    sidebarViews: [],
    sidebarItems: { header: [], footer: [] },
    legacySidebarItems: [],
    workspaceRowBadgeItems: [],
    filePanels: [],
    composerItems: [],
    composerPillItems: [],
    newWorkspaceItems: [],
    workspacePanels: [],
    commandCenterItems: [],
    clientSlashCommands: [],
    attachmentSources: [],
    themes: [],
    timelineTransformers: [],
    timelineRenderers: [],
    notificationOpenHandlers: [],
  };
}
const created: InstalledPlugin[] = [];
function install(serverId?: string) {
  const plugin = installation(serverId);
  created.push(plugin);
  state.plugins.push(plugin);
  return plugin;
}
beforeEach(() => {
  vi.stubGlobal("React", React);
  state.plugins = [];
  state.compact = false;
  state.label = "Host A";
  vi.clearAllMocks();
});
afterEach(async () => {
  cleanup();
  for (const plugin of created.splice(0)) {
    plugin.lifetime.abort();
    plugin.i18n.dispose();
    plugin.queryClient.clear();
    await plugin.paseo.dispose();
  }
  vi.unstubAllGlobals();
});

describe("persistent plugin overlay host", () => {
  it("leaves no layout when no overlay is contributed, including older snapshots", () => {
    const view = render(<PluginOverlays />);
    expect(view.container.childElementCount).toBe(0);
    const plugin = install();
    delete plugin.overlays;
    view.rerender(<PluginOverlays />);
    expect(view.container.childElementCount).toBe(0);
  });

  it("keeps state through screen, sidebar, locale, host-label, and layout changes", () => {
    const plugin = install();
    function App({ route }: { route: string }) {
      return (
        <>
          <main>{route}</main>
          <PluginOverlays />
        </>
      );
    }
    const view = render(<App route="workspace" />);
    fireEvent.click(screen.getByText("count host-a: 0"));
    state.plugins = [{ ...plugin, locale: "zh-CN" }];
    state.label = "Renamed";
    state.compact = true;
    view.rerender(<App route="plugin sidebar" />);
    view.rerender(<App route="settings screen" />);
    expect(screen.getByText("count host-a: 1")).toBeTruthy();
    expect(screen.getByText("Renamed:#111111:true:web")).toBeTruthy();
    expect(state.mounts).toHaveBeenCalledTimes(1);
    expect(state.unmounts).not.toHaveBeenCalled();
  });

  it("provides host-scoped RPC and public navigation to every installation", () => {
    const a = install(),
      b = install("host-b");
    render(<PluginOverlays />);
    for (const hostId of ["host-a", "host-b"]) {
      fireEvent.click(screen.getByText(`agent ${hostId}`));
      fireEvent.click(screen.getByText(`screen ${hostId}`));
      fireEvent.click(screen.getByText(`rpc ${hostId}`));
      expect(state.openAgent).toHaveBeenCalledWith(hostId, { agentId: "main" });
      expect(state.openScreen).toHaveBeenCalledWith(hostId, { screenId: "pets" });
    }
    expect(a.invoke).toHaveBeenCalledWith("pet.status", {});
    expect(b.invoke).toHaveBeenCalledWith("pet.status", {});
    expect(screen.getByText("host-b:#111111:false:web")).toBeTruthy();
  });

  it("tears down removed and replaced installations without disturbing another host", () => {
    const first = install();
    install("host-b");
    const view = render(<PluginOverlays />);
    fireEvent.click(screen.getByText("count host-b: 0"));
    const replacement = installation();
    created.push(replacement);
    state.plugins = [replacement, state.plugins[1]!];
    view.rerender(<PluginOverlays />);
    expect(state.unmounts).toHaveBeenCalledWith("host-a");
    expect(screen.getByText("count host-a: 0")).toBeTruthy();
    expect(screen.getByText("count host-b: 1")).toBeTruthy();
    expect(first.lifetime).not.toBe(replacement.lifetime);
    replacement.lifetime.abort();
    view.rerender(<PluginOverlays />);
    expect(screen.queryByTestId("pet-host-a")).toBeNull();
    state.plugins = [];
    view.rerender(<PluginOverlays />);
    expect(state.unmounts).toHaveBeenCalledWith("host-b");
  });

  it("contains stacking and passes input through its full-size wrappers", () => {
    install();
    render(<PluginOverlays />);
    const layer = screen.getByTestId("plugin-overlays");
    expect(getComputedStyle(layer).position).toBe("absolute");
    expect(getComputedStyle(layer).zIndex).toBe("0");
    expect(getComputedStyle(layer).pointerEvents).toBe("none");
    expect(getComputedStyle(layer).overflowX).toBe("hidden");
    expect(getComputedStyle(layer).overflowY).toBe("hidden");
    const surface = layer.firstElementChild!;
    expect(getComputedStyle(surface).pointerEvents).toBe("none");
    expect(getComputedStyle(surface).zIndex).toBe("0");
  });

  it("contains a throwing overlay without hiding other contributions", () => {
    const plugin = install();
    plugin.overlays!.push({
      id: "broken",
      Component: () => {
        throw new Error("broken overlay");
      },
    });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    render(<PluginOverlays />);
    expect(screen.getByTestId("pet-host-a")).toBeTruthy();
    expect(screen.queryByText(/Plugin failed/)).toBeNull();
    vi.restoreAllMocks();
  });
});
