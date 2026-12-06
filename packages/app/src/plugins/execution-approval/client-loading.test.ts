// eslint-disable-next-line import/no-unassigned-import -- app imports start attachment cleanup.
import "fake-indexeddb/auto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { createPluginReferenceApi } from "@getpaseo/plugin/client/host";
import { expect, it } from "vitest";
import appPackage from "../../../package.json";
import { compileDirectoryPlugin } from "../../../../server/src/server/plugins/compiler";
import { syncPluginCatalog } from "../catalog-sync-model";
import { createPluginClientStateSource } from "../client-state/source";
import { buildPluginCommandCenterContributions } from "../command-center/contributions";
import { createPluginHosts } from "../hosts";
import { PluginRegistry } from "../registry";
import { resolveParameterlessPluginPanelTarget } from "../workspace-panels/resolution";
import { PluginExecutionApprovals } from "./store";

it("loads the real local-plugin counter only after approval and removes it when declined", async () => {
  const directory = fileURLToPath(
    new URL("../../../../../plugin-examples/local-plugin", import.meta.url),
  );
  const compiled = await compileDirectoryPlugin(path.resolve(directory), appPackage.version);
  const pluginId = "matrix-local-example";
  const catalog = [
    {
      id: pluginId,
      requirements: compiled.manifest.requirements,
      clientBundle: compiled.clientBundle!,
    },
  ];
  const values = new Map<string, string>();
  const approvals = new PluginExecutionApprovals({
    getItem: async (key) => values.get(key) ?? null,
    setItem: async (key, value) => {
      values.set(key, value);
    },
    removeItem: async (key) => {
      values.delete(key);
    },
  });
  const client = new DaemonClient({
    url: "ws://127.0.0.1:1",
    clientId: "client-loading-test",
    reconnect: { enabled: false },
  });
  let agentObservations = 0;
  let agentReleases = 0;
  Object.assign(client, {
    getPluginCatalog: async () => catalog,
    observeEvents() {
      const snapshot = { requestId: "catalog", subscriptionId: "catalog" };
      return {
        subscriptionId: snapshot.subscriptionId,
        ready: Promise.resolve(snapshot),
        subscribe(observer: { snapshot(value: typeof snapshot): void }) {
          observer.snapshot(snapshot);
          return () => {};
        },
        release: async () => {},
      };
    },
    observeAgents() {
      agentObservations++;
      const snapshot = { entries: [], subscriptionId: "agents" };
      return {
        subscriptionId: snapshot.subscriptionId,
        ready: Promise.resolve(snapshot),
        subscribe(observer: { snapshot(value: typeof snapshot): void }) {
          observer.snapshot(snapshot);
          return () => {};
        },
        release: async () => {
          agentReleases++;
        },
      };
    },
  });
  const registry = new PluginRegistry({
    localeSource: { getLocale: () => "zh-CN", subscribe: () => () => {} },
    version: appPackage.version,
    isExecutionApproved: (serverId, id) => approvals.isApproved(serverId, id),
    createRuntime: (installation) => ({
      paseo: createPluginReferenceApi({
        paseo: installation.paseo,
        resolveHost: () => installation.paseo,
        readProject: () => null,
        navigation: {
          openWorkspace() {},
          openAgent() {},
          openTerminal() {},
          openProject() {},
        },
      }),
      i18n: installation.i18n,
      hosts: createPluginHosts(
        {
          getHosts: () => [],
          getSnapshot: () => null,
          subscribeAll: () => () => {},
          subscribeHostList: () => () => {},
        },
        installation.lifetime.signal,
      ),
      rpc: async () => {
        throw new Error("Unexpected RPC");
      },
      openScreen() {},
      openSurface() {},
      openSettings() {},
      openPanel() {},
      composers: () => [],
      workspaceLayout: () => {
        throw new Error("Unexpected layout");
      },
      playAudio: async () => {},
      addComposerPill: () => ({ update() {}, remove() {} }),
      addHeaderButton: () => ({ update() {}, remove() {} }),
      subscribe: () => {
        throw new Error("Unexpected subscription");
      },
    }),
  });
  const stop = syncPluginCatalog({
    serverId: "matrix-host",
    client,
    audio: { play: async () => 0 },
    connected: true,
    supported: true,
    registry,
    approvals,
  });
  try {
    await expect.poll(() => registry.getCatalogStatus("matrix-host")).toBe("ready");
    expect(approvals.getQueueState().current?.pluginId).toBe(pluginId);
    expect(registry.getEvaluationError("matrix-host", pluginId)).toBeUndefined();
    expect(registry.getSnapshot()).toEqual([]);
    expect(agentObservations).toBe(0);

    approvals.answer(approvals.getQueueState().current!.id, "approved");
    expect(registry.getEvaluationError("matrix-host", pluginId)).toBeUndefined();
    const installed = registry.getSnapshot()[0]!;
    expect(installed.workspacePanels.map(({ id }) => id)).toEqual(["counter"]);
    expect(installed.commandCenterItems.map(({ id }) => id)).toEqual(["open-counter"]);
    expect(resolveParameterlessPluginPanelTarget(pluginId, installed.workspacePanels[0]!)).toEqual({
      kind: "plugin",
      pluginId,
      panelId: "counter",
      context: "workspace",
    });
    const source = {
      plugins: registry.getSnapshot(),
      state: createPluginClientStateSource("matrix-host"),
      agentId: null,
      navigation: {
        openSettings() {},
        openSurface() {},
        openWorkspacePanel() {},
        openAgentPanel() {},
      },
      reportError(error: unknown) {
        throw error;
      },
    };
    expect(buildPluginCommandCenterContributions({ ...source, workspaceId: null })).toEqual([]);
    expect(
      buildPluginCommandCenterContributions({ ...source, workspaceId: "workspace" }),
    ).toMatchObject([{ presentation: { kind: "action", title: "Open plugin counter" } }]);
    await expect.poll(() => agentObservations).toBe(1);

    approvals.setDecision("matrix-host", pluginId, "declined");
    expect(registry.getSnapshot()).toEqual([]);
    expect(installed.lifetime.signal.aborted).toBe(true);
    await expect.poll(() => agentReleases).toBe(1);
  } finally {
    stop();
    registry.removeHost("matrix-host");
    await client.close();
  }
}, 20_000);
