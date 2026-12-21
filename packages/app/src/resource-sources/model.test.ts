import { describe, expect, it } from "vitest";
import type {
  PluginMarketplaceSummary,
  PluginSummary,
  PluginUpdatePreview,
  PluginUpdateProposal,
} from "@getpaseo/protocol/messages";
import {
  buildResourceSourceOptions,
  DEFAULT_RESOURCE_SOURCE_KEY,
  groupResourceSourceUpdates,
  parseResourceSourceKey,
  resolveResourceSourceUpdates,
  resourceSourceKey,
} from "./model";

function pluginSummary(overrides: Partial<PluginSummary>): PluginSummary {
  return {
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
    skills: [],
    mcpServers: [],
    httpServices: [],
    apps: [],
    unsupportedComponents: [],
    warnings: [],
    ...overrides,
  };
}

function managedPreview(overrides: Partial<PluginUpdatePreview> = {}): PluginUpdatePreview {
  const proposal: PluginUpdateProposal = {
    id: "demo",
    expected: {
      identity: { kind: "git", remote: "https://example.com/demo.git", pluginPath: "." },
      installationRoot: "/tmp/demo",
      revision: "a".repeat(40),
    },
    target: { kind: "git", commit: "b".repeat(40) },
  };
  return {
    id: "demo",
    outcome: "update",
    current: {
      identity: { kind: "git", remote: "https://example.com/demo.git", pluginPath: "." },
      currentRevision: "a".repeat(40),
    },
    target: { kind: "git", commit: "b".repeat(40) },
    links: [],
    proposal,
    ...overrides,
  };
}

const marketplaces: PluginMarketplaceSummary[] = [
  {
    id: "marketplace-abc",
    name: "local",
    displayName: "Local market",
    path: "/tmp/marketplace.json",
    removable: true,
    pluginCount: 1,
    error: null,
  },
];

describe("resource source keys", () => {
  it("round-trips registry and marketplace sources", () => {
    expect(resourceSourceKey({ type: "plugin-registry" })).toBe(DEFAULT_RESOURCE_SOURCE_KEY);
    expect(parseResourceSourceKey(DEFAULT_RESOURCE_SOURCE_KEY)).toEqual({
      type: "plugin-registry",
    });
    const key = resourceSourceKey({ type: "plugin-marketplace", marketplaceId: "marketplace-abc" });
    expect(parseResourceSourceKey(key)).toEqual({
      type: "plugin-marketplace",
      marketplaceId: "marketplace-abc",
    });
  });

  it("lists the registry first and then each marketplace", () => {
    expect(
      buildResourceSourceOptions(marketplaces, {
        registry: "Plugin registry",
        marketplace: (name) => `Marketplace: ${name}`,
      }),
    ).toEqual([
      { value: DEFAULT_RESOURCE_SOURCE_KEY, label: "Plugin registry" },
      { value: "plugin-marketplace:marketplace-abc", label: "Marketplace: Local market" },
    ]);
  });
});

describe("resolveResourceSourceUpdates", () => {
  it("lists managed updates for skills with the current and target revisions", () => {
    const items = resolveResourceSourceUpdates({
      kind: "skills",
      source: { type: "plugin-registry" },
      plugins: [pluginSummary({ skills: ["deploy", "review"] })],
      previews: [managedPreview()],
    });
    expect(items.map((item) => item.resourceName)).toEqual(["deploy", "review"]);
    expect(items.every((item) => item.targetKind === "managed")).toBe(true);
    expect(items[0]?.pluginDisplayName).toBe("Demo");
    expect(items[0]?.currentLabel).toBe("aaaaaaa");
    expect(items[0]?.targetLabel).toBe("bbbbbbb");
  });

  it("lists MCP servers and runtime-only plugins as tools", () => {
    const items = resolveResourceSourceUpdates({
      kind: "tools",
      source: { type: "plugin-registry" },
      plugins: [
        pluginSummary({ skills: ["deploy"], mcpServers: ["browser"] }),
        pluginSummary({
          id: "installed:runtime",
          pluginId: "runtime",
          name: "runtime",
          displayName: "Runtime",
          runtime: { path: "/tmp/runtime", enabled: true, status: "running" },
        }),
      ],
      previews: [managedPreview(), managedPreview({ id: "runtime" })],
    });
    expect(
      items.map((item) => `${item.pluginId}:${item.resourceType}:${item.resourceName}`),
    ).toEqual(["demo:mcp:browser", "runtime:runtime:Runtime"]);
  });

  it("shows marketplace updates only for the selected marketplace", () => {
    const marketplacePlugin = pluginSummary({
      id: "marketplace-abc:demo",
      pluginId: "demo",
      marketplaceId: "marketplace-abc",
      version: "2.0.0",
      updateAvailable: true,
      skills: ["deploy"],
      mcpServers: ["browser"],
    });
    const otherMarketplace = pluginSummary({
      id: "marketplace-other:other",
      pluginId: "other",
      marketplaceId: "marketplace-other",
      updateAvailable: true,
      skills: ["other"],
    });

    const items = resolveResourceSourceUpdates({
      kind: "skills",
      source: { type: "plugin-marketplace", marketplaceId: "marketplace-abc" },
      plugins: [marketplacePlugin, otherMarketplace],
      previews: [managedPreview()],
    });

    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      pluginId: "demo",
      resourceName: "deploy",
      targetKind: "marketplace",
      marketplaceId: "marketplace-abc",
      marketplaceEntryName: "demo",
      targetLabel: "v2.0.0",
    });
  });

  it("ignores marketplace updates when the registry source is selected", () => {
    const items = resolveResourceSourceUpdates({
      kind: "skills",
      source: { type: "plugin-registry" },
      plugins: [
        pluginSummary({
          id: "marketplace-abc:demo",
          marketplaceId: "marketplace-abc",
          updateAvailable: true,
          skills: ["deploy"],
        }),
      ],
      previews: [],
    });
    expect(items).toEqual([]);
  });
});

describe("groupResourceSourceUpdates", () => {
  it("groups resources from the same plugin into one update run", () => {
    const items = resolveResourceSourceUpdates({
      kind: "skills",
      source: { type: "plugin-registry" },
      plugins: [pluginSummary({ skills: ["deploy", "review"] })],
      previews: [managedPreview()],
    });
    const groups = groupResourceSourceUpdates(items);
    expect(groups).toHaveLength(1);
    expect(groups[0]?.proposals).toHaveLength(1);
    expect(groups[0]?.pluginId).toBe("demo");
  });

  it("groups marketplace updates by plugin and keeps the marketplace entry name", () => {
    const items = resolveResourceSourceUpdates({
      kind: "tools",
      source: { type: "plugin-marketplace", marketplaceId: "marketplace-abc" },
      plugins: [
        pluginSummary({
          id: "marketplace-abc:demo",
          pluginId: "demo",
          marketplaceId: "marketplace-abc",
          updateAvailable: true,
          mcpServers: ["browser", "search"],
        }),
      ],
      previews: [],
    });
    const groups = groupResourceSourceUpdates(items);
    expect(groups).toHaveLength(1);
    expect(groups[0]).toMatchObject({
      targetKind: "marketplace",
      marketplaceId: "marketplace-abc",
      marketplaceEntryName: "demo",
      proposals: [],
    });
  });
});
