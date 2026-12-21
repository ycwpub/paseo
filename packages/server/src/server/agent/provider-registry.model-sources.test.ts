import { describe, expect, test, vi } from "vitest";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import type { AgentModelDefinition, AgentSessionConfig } from "./agent-sdk-types.js";
import { buildProviderRegistry } from "./provider-registry.js";

const provider = "source-test-provider";
const nativeModels: AgentModelDefinition[] = [
  { provider, id: "native", label: "Native", isDefault: true },
  { provider, id: "shared", label: "Native shared" },
];

function registry(options: {
  override?: ProviderOverride;
  sourceModels?: Array<{ id: string; label: string; hidden?: boolean; priority?: number }>;
  resolveModelAlias?: (provider: string, modelId: string) => string;
  onCreateSession?: (config: AgentSessionConfig) => void;
}) {
  const client = createTestAgentClient(provider, {
    beforeCreateSession: async (config) => options.onCreateSession?.(config),
  });
  client.fetchCatalog = vi.fn(async () => ({ models: nativeModels, modes: [] }));
  return buildProviderRegistry(createTestLogger(), {
    pluginProviders: {
      [provider]: {
        id: provider,
        label: "Source test",
        description: "Test provider",
        modes: [],
        defaultModeId: null,
        supportsExactMcpPreapproval: false,
        supportsLaunchWrap: false,
        createClient: () => client,
      },
    },
    providerOverrides: { [provider]: options.override ?? {} },
    modelSourceModels: () => options.sourceModels ?? [],
    resolveModelAlias: options.resolveModelAlias,
  })[provider]!;
}

describe("registry model source overlay", () => {
  test("orders configured models above source models above native discovery", async () => {
    const entry = registry({
      override: {
        modelLabels: { shared: "User label" },
        additionalModels: [{ id: "configured", label: "Configured" }],
      },
      sourceModels: [
        { id: "shared", label: "Source shared" },
        { id: "from-source", label: "From source" },
      ],
    });
    const catalog = await entry.fetchCatalog({ scope: "global" });
    expect(catalog.models.map((model) => model.id)).toEqual([
      "native",
      "shared",
      "from-source",
      "configured",
    ]);
    expect(catalog.models.find((model) => model.id === "shared")?.label).toBe("User label");
    expect(catalog.models.find((model) => model.id === "from-source")?.label).toBe("From source");
  });

  test("takes source metadata over discovery when the user has not overridden it", async () => {
    const entry = registry({ sourceModels: [{ id: "shared", label: "Source shared" }] });
    const catalog = await entry.fetchCatalog({ scope: "global" });
    expect(catalog.models.find((model) => model.id === "shared")?.label).toBe("Source shared");
  });

  test("defaults configured models to source names and lets explicit renames override them", async () => {
    const id = "ledger-ep-20261214193227-fjkqw";
    const configured = [{ id, label: "DeepSeek V4.1 Flash（团队方舟 · 聚合代理）" }];
    const sourceModels = [{ id, label: "DeepSeek-V4.1-Flash" }];
    const defaulted = registry({ override: { models: configured }, sourceModels });
    expect(
      (await defaulted.fetchCatalog({ scope: "global" })).models.find((model) => model.id === id)
        ?.label,
    ).toBe("DeepSeek-V4.1-Flash");

    const renamed = registry({
      override: { models: configured, modelLabels: { [id]: "DeepSeek 日常" } },
      sourceModels,
    });
    expect(
      (await renamed.fetchCatalog({ scope: "global" })).models.find((model) => model.id === id)
        ?.label,
    ).toBe("DeepSeek 日常");
  });

  test("orders configured models by model source priority before configured-only models", async () => {
    const entry = registry({
      override: {
        models: [
          { id: "ferry-configured", label: "Old ferry name" },
          { id: "ledger", label: "Old ledger name" },
          { id: "configured-only", label: "Configured only" },
        ],
      },
      sourceModels: [
        { id: "ledger", label: "Ledger", priority: 50 },
        { id: "ferry-configured", label: "Ferry source", priority: 100 },
        { id: "source-only", label: "Source only", priority: 200 },
      ],
    });
    const catalog = await entry.fetchCatalog({ scope: "global" });
    expect(catalog.models.map((model) => model.id)).toEqual([
      "ledger",
      "ferry-configured",
      "source-only",
      "configured-only",
    ]);
    expect(catalog.models.find((model) => model.id === "ledger")?.label).toBe("Ledger");
    expect(catalog.models.find((model) => model.id === "ferry-configured")?.label).toBe(
      "Ferry source",
    );
    expect(catalog.models.find((model) => model.id === "configured-only")?.label).toBe(
      "Configured only",
    );
  });

  test("keeps source-only models visible when configured models replace discovery", async () => {
    const entry = registry({
      override: {
        models: [{ id: "shared", label: "Configured shared" }],
      },
      sourceModels: [
        { id: "shared", label: "Source shared" },
        { id: "from-source", label: "From source" },
      ],
    });
    const catalog = await entry.fetchCatalog({ scope: "global" });
    expect(catalog.models.map((model) => model.id)).toEqual(["shared", "from-source"]);
    expect(catalog.models.find((model) => model.id === "shared")?.label).toBe("Source shared");
    expect(catalog.models.find((model) => model.id === "from-source")?.label).toBe("From source");
  });

  test("hides hidden source models unless explicitly shown", async () => {
    const hidden = registry({
      override: {},
      sourceModels: [
        { id: "visible", label: "Visible" },
        { id: "hidden", label: "Hidden", hidden: true },
      ],
    });
    expect(
      (await hidden.fetchCatalog({ scope: "global" })).models.map((model) => model.id),
    ).not.toContain("hidden");

    const shown = registry({
      override: { shownModels: ["hidden"] },
      sourceModels: [
        { id: "visible", label: "Visible" },
        { id: "hidden", label: "Hidden", hidden: true },
      ],
    });
    expect(
      (await shown.fetchCatalog({ scope: "global" })).models.map((model) => model.id),
    ).toContain("hidden");
  });

  test("applies user exclusions and labels to source models without being overwritten", async () => {
    const entry = registry({
      override: {
        modelLabels: { "from-source": "My name" },
        excludedModels: ["hidden-source"],
      },
      sourceModels: [
        { id: "from-source", label: "From source" },
        { id: "hidden-source", label: "Hidden source" },
      ],
    });
    const catalog = await entry.fetchCatalog({ scope: "global" });
    expect(catalog.models.find((model) => model.id === "from-source")?.label).toBe("My name");
    expect(catalog.models.map((model) => model.id)).not.toContain("hidden-source");
  });

  test("maps aliases before sessions cross the provider boundary", async () => {
    const seen: string[] = [];
    const entry = registry({
      resolveModelAlias: (_provider, modelId) => (modelId === "old-model" ? "new-model" : modelId),
      onCreateSession: (config) => {
        if (config.model) seen.push(config.model);
      },
    });
    const client = entry.createClient(createTestLogger());
    const session = await client.createSession({
      provider,
      cwd: process.cwd(),
      model: "old-model",
    });
    expect(seen).toEqual(["new-model"]);
    await session.close();
  });
});
