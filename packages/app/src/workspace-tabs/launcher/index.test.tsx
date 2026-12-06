import { indexedDB, IDBKeyRange } from "fake-indexeddb";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { NewTabSelection } from "@/workspace-tabs/new-tab";

Object.assign(globalThis, { indexedDB, IDBKeyRange });

const { DaemonClient } = await import("@getpaseo/client/internal/daemon-client");
const { pluginExecutionApprovals } = await import("@/plugins/execution-approval");
const { pluginRegistry } = await import("@/plugins/registry");
const { buildPluginWorkspaceTabLaunchItems } = await import("./index");

const SERVER_ID = "server-launcher";
const fakeDaemon = new DaemonClient({
  url: "ws://127.0.0.1:1",
  clientId: "launcher-test",
  reconnect: { enabled: false },
});
Object.assign(fakeDaemon, {
  observeEvents: () => ({
    ready: Promise.resolve({ subscriptionId: "events" }),
    subscribe: () => () => undefined,
    release: async () => undefined,
  }),
});

describe("buildPluginWorkspaceTabLaunchItems", () => {
  beforeEach(() => {
    pluginExecutionApprovals.setDecision(SERVER_ID, "launcher-plugin", "approved");
    pluginRegistry.installCatalog(
      SERVER_ID,
      [
        {
          id: "launcher-plugin",
          requirements: { paseo: ">=0.8.0" },
          clientBundle: `(function(require) {
            const { z } = require("zod");
            const Component = () => null;
            return { default: function(client) {
              client.addWorkspacePanel({
                id: "no-params",
                title: "No Params",
                icon: "File",
                Component,
              });
              client.addWorkspacePanel({
                id: "optional-params",
                title: "Optional Params",
                icon: "File",
                params: z.object({ filter: z.string().default("open") }),
                identity: (p) => p.filter,
                Component,
              });
              client.addWorkspacePanel({
                id: "required-params",
                title: "Required Params",
                icon: "File",
                params: z.object({ prNumber: z.number() }),
                identity: (p) => String(p.prNumber),
                Component,
              });
              client.addWorkspacePanel({
                id: "broken-identity",
                title: "Broken Identity",
                icon: "File",
                identity: () => {
                  throw new Error("identity boom");
                },
                Component,
              });
              return function() {};
            }};
          })`,
        },
      ],
      { client: fakeDaemon, audio: { play: async () => 0 } },
    );
  });

  afterEach(() => {
    pluginRegistry.removeHost(SERVER_ID);
    pluginExecutionApprovals.clearHost(SERVER_ID);
    vi.restoreAllMocks();
  });

  it("excludes panels whose schema rejects {} and isolates throwing panels", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const launched: NewTabSelection[] = [];

    const items = buildPluginWorkspaceTabLaunchItems({
      plugins: pluginRegistry.getSnapshot(),
      serverId: SERVER_ID,
      host: "main",
      launchSelection: (selection) => () => launched.push(selection),
    });

    expect(items.map((item) => item.id)).toEqual([
      "plugin:launcher-plugin:no-params",
      "plugin:launcher-plugin:optional-params",
    ]);
    expect(warn).toHaveBeenCalledTimes(1);

    items[1]?.launch({ kind: "open" });
    expect(launched).toEqual([
      {
        kind: "target",
        target: {
          kind: "plugin",
          pluginId: "launcher-plugin",
          panelId: "optional-params",
          context: "workspace",
          params: { filter: "open" },
          identityKey: "open",
        },
      },
    ]);
  });
});
