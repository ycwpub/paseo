import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { PluginState } from "@getpaseo/protocol/messages";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { McpStore } from "../mcp/mcp-store.js";
import { SkillStore } from "../skill/skill-store.js";
import { mergePluginState, UnifiedPluginService } from "./unified-plugin-service.js";

function emptyResourceState(): PluginState {
  return { plugins: [], marketplaces: [] };
}

describe("mergePluginState", () => {
  it("adds runtime-only plugins to the unified catalog", () => {
    const state = mergePluginState(emptyResourceState(), [
      {
        id: "runtime-only",
        path: "/plugins/runtime-only",
        enabled: true,
        status: "running",
        source: "directory",
      },
    ]);

    expect(state.plugins).toEqual([
      expect.objectContaining({
        id: "runtime:runtime-only",
        pluginId: "runtime-only",
        installed: true,
        runtime: expect.objectContaining({ status: "running" }),
      }),
    ]);
  });

  it("merges runtime code and declarative resources under one plugin ID", () => {
    const state = mergePluginState(
      {
        marketplaces: [],
        plugins: [
          {
            id: "installed:demo-plugin",
            pluginId: "demo-plugin",
            name: "demo-plugin",
            displayName: "Demo",
            version: "1.0.0",
            description: "Demo plugin",
            keywords: [],
            sourceType: "local",
            sourcePath: "/plugins/demo",
            installed: true,
            enabled: true,
            installable: false,
            updateAvailable: false,
            skills: ["review"],
            mcpServers: [],
            httpServices: [],
            apps: [],
            unsupportedComponents: [],
            warnings: [],
          },
        ],
      },
      [
        {
          id: "demo-plugin",
          path: "/plugins/demo",
          enabled: true,
          status: "failed",
          error: "runtime failed",
        },
      ],
    );

    expect(state.plugins).toHaveLength(1);
    expect(state.plugins[0]).toMatchObject({
      pluginId: "demo-plugin",
      skills: ["review"],
      runtime: { status: "failed", error: "runtime failed" },
      warnings: ["runtime failed"],
    });
  });
});

it("awaits resource persistence across unified install, enable, restart and uninstall", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "paseo-unified-resources-"));
  const paseoHome = path.join(root, "home");
  const pluginRoot = path.join(root, "plugin");
  const logger = createTestLogger();
  const createService = () =>
    new UnifiedPluginService({
      paseoHome,
      logger,
      daemonConfigStore: new DaemonConfigStore(paseoHome, {
        mcp: { injectIntoAgents: true },
        browserTools: { enabled: false },
        providers: {},
        metadataGeneration: { providers: [] },
        autoArchiveAfterMerge: false,
        enableTerminalAgentHooks: false,
        appendSystemPrompt: "",
        pluginsEnabled: true,
        plugins: {},
      }),
      daemonVersion: "0.19.2",
      mcpStore: new McpStore({ paseoHome, logger }),
      skillStore: new SkillStore({ paseoHome, logger }),
      bundledMarketplacePaths: [],
    });
  try {
    await mkdir(path.join(pluginRoot, ".codex-plugin"), { recursive: true });
    await writeFile(
      path.join(pluginRoot, ".codex-plugin", "plugin.json"),
      JSON.stringify({
        name: "resource-demo",
        version: "1.0.0",
        description: "Demo",
        skills: "./skills/",
      }),
    );
    await mkdir(path.join(pluginRoot, "skills", "review"), { recursive: true });
    await writeFile(
      path.join(pluginRoot, "skills", "review", "SKILL.md"),
      "---\nname: review\ndescription: Review\n---\nReview the change.\n",
    );
    const service = createService();
    await service.initialize();
    const notifications: string[] = [];
    const unsubscribe = service.subscribe((id) => notifications.push(id));
    const installed = await service.install({ type: "local", path: pluginRoot });
    expect(notifications).toEqual(["resource-demo"]);
    expect(installed.state.plugins).toContainEqual(
      expect.objectContaining({
        pluginId: "resource-demo",
        installed: true,
        enabled: true,
      }),
    );
    expect(await service.getInstalledPackagePath("resource-demo")).toBeTypeOf("string");
    const disabled = await service.setEnabled("resource-demo", false);
    expect(notifications).toEqual(["resource-demo", "resource-demo"]);
    expect(disabled.plugin.enabled).toBe(false);
    const restored = createService();
    await restored.initialize();
    const restoredNotifications: string[] = [];
    const stopRestored = restored.subscribe((id) => restoredNotifications.push(id));
    expect((await restored.refresh()).plugins).toContainEqual(
      expect.objectContaining({
        pluginId: "resource-demo",
        installed: true,
        enabled: false,
      }),
    );
    expect((await restored.setEnabled("resource-demo", true)).plugin.enabled).toBe(true);
    const removed = await restored.uninstall("resource-demo");
    expect(removed.ok).toBe(true);
    expect(removed.state.plugins.some((plugin) => plugin.installed)).toBe(false);
    expect(restoredNotifications).toEqual(["resource-demo", "resource-demo"]);
    unsubscribe();
    const count = notifications.length;
    await service.uninstall("resource-demo");
    expect(notifications).toHaveLength(count);
    stopRestored();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
