import { beforeEach, describe, expect, it } from "vitest";
import type { PluginSummary } from "@getpaseo/protocol/messages";
import {
  installedPluginEntryKey,
  resolveInstalledPluginEntries,
  resolvePluginAppSelection,
  type InstalledPluginEntry,
} from "@/plugins/sidebar-panel/model";
import { usePluginAppPanelStore } from "@/plugins/sidebar-panel/selection-store";

function plugin(displayName: string, overrides: Partial<PluginSummary> = {}): PluginSummary {
  return {
    id: `installed:${displayName}`,
    pluginId: displayName.toLowerCase(),
    name: displayName.toLowerCase(),
    displayName,
    version: "1.0.0",
    description: "",
    keywords: [],
    sourceType: "local",
    installed: true,
    enabled: true,
    installable: false,
    updateAvailable: false,
    skills: [],
    mcpServers: [],
    httpServices: [],
    apps: [
      {
        id: "main",
        project: {
          idField: "projectId",
          selectorLabel: "Project",
          selectorDescription: "Project context",
          createNameLabel: "New Project name",
          createNamePlaceholder: "Name",
        },
      },
    ],
    unsupportedComponents: [],
    warnings: [],
    ...overrides,
  };
}

describe("plugin sidebar panel model", () => {
  beforeEach(() => {
    usePluginAppPanelStore.setState({ selection: null });
  });

  it("exposes every installed plugin and opens an app when one is enabled", () => {
    const entries = resolveInstalledPluginEntries([
      plugin("Zulu"),
      plugin("Alpha"),
      plugin("Disabled", { enabled: false }),
      plugin("Unavailable", { installed: false }),
      plugin("No app", { apps: [] }),
    ]);

    expect(entries.map((entry) => entry.plugin.displayName)).toEqual([
      "Alpha",
      "Disabled",
      "No app",
      "Zulu",
    ]);
    expect(entries.find((entry) => entry.plugin.displayName === "Alpha")?.app?.id).toBe("main");
    expect(entries.find((entry) => entry.plugin.displayName === "Disabled")?.app).toBeNull();
    expect(entries.find((entry) => entry.plugin.displayName === "No app")?.app).toBeNull();
  });

  it("tolerates an unavailable plugin list and legacy plugins without apps", () => {
    const legacyPlugin = {
      ...plugin("Legacy"),
      apps: undefined,
    } as unknown as PluginSummary;

    expect(resolveInstalledPluginEntries(undefined)).toEqual([]);
    expect(resolveInstalledPluginEntries(null)).toEqual([]);
    expect(resolveInstalledPluginEntries([legacyPlugin])).toEqual([
      { plugin: legacyPlugin, app: null },
    ]);
  });

  it("drops malformed plugin entries before the sidebar key extractor sees them", () => {
    const malformed = undefined as unknown as PluginSummary;

    expect(resolveInstalledPluginEntries([malformed, plugin("Valid")])).toEqual([
      { plugin: plugin("Valid"), app: plugin("Valid").enabled ? plugin("Valid").apps?.[0] : null },
    ]);
  });

  it("returns an empty key for a malformed runtime entry", () => {
    expect(installedPluginEntryKey({} as InstalledPluginEntry)).toBe("");
  });

  it("applies the persisted plugin order and appends newly installed plugins", () => {
    const entries = resolveInstalledPluginEntries(
      [plugin("Zulu"), plugin("Alpha"), plugin("Beta")],
      ["zulu", "alpha"],
    );

    expect(entries.map(installedPluginEntryKey)).toEqual(["zulu", "alpha", "beta"]);
  });

  it("opens, closes, and switches the selected plugin app", () => {
    const alpha = resolvePluginAppSelection(
      "server-a",
      resolveInstalledPluginEntries([plugin("Alpha")])[0]!,
    );
    const beta = resolvePluginAppSelection(
      "server-a",
      resolveInstalledPluginEntries([plugin("Beta")])[0]!,
    );

    usePluginAppPanelStore.getState().toggle(alpha);
    expect(usePluginAppPanelStore.getState().selection).toEqual(alpha);

    usePluginAppPanelStore.getState().toggle(alpha);
    expect(usePluginAppPanelStore.getState().selection).toBeNull();

    usePluginAppPanelStore.getState().toggle(alpha);
    usePluginAppPanelStore.getState().toggle(beta);
    expect(usePluginAppPanelStore.getState().selection).toEqual(beta);

    usePluginAppPanelStore.getState().open(beta);
    usePluginAppPanelStore.getState().open(beta);
    expect(usePluginAppPanelStore.getState().selection).toEqual(beta);

    usePluginAppPanelStore.getState().close();
    expect(usePluginAppPanelStore.getState().selection).toBeNull();
  });

  it("treats different linked plugin projects as different selections", () => {
    const base = resolvePluginAppSelection(
      "server-a",
      resolveInstalledPluginEntries([plugin("Alpha")])[0]!,
    );
    const first = { ...base, projectId: "project-a", pluginProjectId: "flow-a" };
    const second = { ...base, projectId: "project-b", pluginProjectId: "flow-b" };

    usePluginAppPanelStore.getState().toggle(first);
    usePluginAppPanelStore.getState().toggle(second);

    expect(usePluginAppPanelStore.getState().selection).toEqual(second);
  });
});
