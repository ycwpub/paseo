import { beforeEach, describe, expect, it, vi } from "vitest";

const listUnifiedPluginsFromClient = vi.fn(async () => ({
  plugins: [
    {
      id: "runtime:example",
      pluginId: "example",
      name: "example",
      displayName: "Example",
      version: "1.0.0",
      description: "Example plugin",
      keywords: [],
      sourceType: "local" as const,
      sourcePath: "/tmp/example",
      installed: true,
      enabled: true,
      installable: false,
      updateAvailable: false,
      skills: ["review"],
      mcpServers: [],
      httpServices: [],
      apps: [],
      runtime: {
        path: "/tmp/example",
        enabled: true,
        status: "running" as const,
        source: "directory" as const,
      },
      unsupportedComponents: [],
      warnings: [],
    },
  ],
  marketplaces: [],
  error: null,
}));

const reloadPlugin = vi.fn(async (id: string) => ({
  id,
  path: "/bundled/workbench",
  enabled: true,
  status: "running" as const,
}));
const client = { listUnifiedPlugins: listUnifiedPluginsFromClient, reloadPlugin };

vi.mock("./shared.js", () => ({
  withPluginManagementClient: vi.fn(
    async (_host: string | undefined, run: (value: typeof client) => Promise<unknown>) =>
      run(client),
  ),
  withPluginSourceClient: vi.fn(
    async (_host: string | undefined, run: (value: typeof client) => Promise<unknown>) =>
      run(client),
  ),
}));

import { actOnUnifiedPlugin, listUnifiedPlugins, unifiedPluginSchema } from "./unified-catalog.js";

describe("unified plugin CLI catalog", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("lists runtime and declarative resources as one plugin", async () => {
    const plugins = await listUnifiedPlugins(undefined);

    expect(plugins).toHaveLength(1);
    expect(plugins[0]).toMatchObject({
      pluginId: "example",
      skills: ["review"],
      runtime: { status: "running" },
    });
    expect(unifiedPluginSchema.idField(plugins[0]!)).toBe("example");
  });

  it("reports a successfully reloaded bundled plugin absent from the configured catalog", async () => {
    const plugin = await actOnUnifiedPlugin("reload", "agent-dock-workbench", {
      kind: "instance",
      home: "/tmp/sandbox",
    });
    expect(reloadPlugin).toHaveBeenCalledWith("agent-dock-workbench");
    expect(plugin).toMatchObject({
      pluginId: "agent-dock-workbench",
      installed: true,
      runtime: { status: "running", path: "/bundled/workbench" },
    });
  });
});
