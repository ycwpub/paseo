import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import type { PluginState } from "@getpaseo/protocol/messages";
import { expect, test } from "vitest";
import { observePluginSidebarCatalog } from "../../../../app/src/plugins/sidebar-panel/catalog-feed.js";
import { DaemonClient } from "../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../test-utils/paseo-daemon.js";

test.each(["resources", "mixed"] as const)(
  "%s catalog stays live through install, disable, enable and hot uninstall",
  async (kind) => {
    const root = await mkdtemp(path.join(tmpdir(), "paseo-hot-catalog-"));
    const fixture = path.join(root, "fixture");
    const id = `hot-${kind}`;
    await mkdir(path.join(fixture, ".codex-plugin"), { recursive: true });
    await writeFile(
      path.join(fixture, ".codex-plugin", "plugin.json"),
      JSON.stringify({
        name: id,
        version: "1.0.0",
        description: "Isolated catalog probe",
        apps: "./.app.json",
      }),
    );
    await writeFile(
      path.join(fixture, ".app.json"),
      JSON.stringify({
        apps: { probe: { id: "probe", icon: "Blocks" } },
      }),
    );
    if (kind === "mixed") {
      await writeFile(
        path.join(fixture, "paseo-plugin.json"),
        JSON.stringify({
          id,
          requirements: { paseo: ">=0.19.2" },
        }),
      );
      await writeFile(
        path.join(fixture, "index.client.tsx"),
        `export default function(client) {
        client.addScreen({id: "probe", title: "Probe", Component: () => null});
        return () => {};
      }`,
      );
    }
    const daemon = await createTestPaseoDaemon({
      paseoHomeRoot: path.join(root, "daemon"),
      pluginsEnabled: true,
      mcpEnabled: false,
    });
    const client = new DaemonClient({ url: `ws://127.0.0.1:${daemon.port}/ws` });
    const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ["plugin-catalog", "isolated"];
    const observer = new QueryObserver<PluginState>(cache, {
      queryKey: key,
      queryFn: () => client.listUnifiedPlugins(),
    });
    let refreshes = 0;
    const stopQuery = observer.subscribe(() => {});
    let stopFeed = () => {};
    try {
      await client.connect();
      stopFeed = observePluginSidebarCatalog(client, () => {
        refreshes++;
        void cache.invalidateQueries({ queryKey: key });
      });
      const entries = () => cache.getQueryData<PluginState>(key)?.plugins ?? [];
      await expect.poll(() => refreshes).toBeGreaterThan(0);
      expect((await client.installPlugin({ type: "local", path: fixture })).error).toBeNull();
      await expect.poll(() => entries().some((p) => p.pluginId === id && p.installed)).toBe(true);
      expect((await client.setPluginEnabled(id, false)).error).toBeNull();
      await expect.poll(() => entries().find((p) => p.pluginId === id)?.enabled).toBe(false);
      expect((await client.setPluginEnabled(id, true)).error).toBeNull();
      await expect.poll(() => entries().find((p) => p.pluginId === id)?.enabled).toBe(true);
      expect((await client.uninstallPlugin(id)).ok).toBe(true);
      await expect.poll(() => entries().some((p) => p.pluginId === id && p.installed)).toBe(false);
      expect((await client.getPluginCatalog()).some((p) => p.id === id)).toBe(false);
      expect(refreshes).toBeGreaterThanOrEqual(5);
    } finally {
      stopFeed();
      stopQuery();
      cache.clear();
      await client.close();
      await daemon.close();
      await rm(root, { recursive: true, force: true });
    }
  },
  30_000,
);
