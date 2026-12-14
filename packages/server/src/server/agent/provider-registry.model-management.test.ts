import { describe, expect, test, vi } from "vitest";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createTestAgentClient } from "../test-utils/fake-agent-client.js";
import type { AgentModelDefinition } from "./agent-sdk-types.js";
import { buildProviderRegistry } from "./provider-registry.js";

const provider = "ordinary-plugin";
const nativeModels: AgentModelDefinition[] = [
  { provider, id: "native-id", label: "Native", isDefault: true },
  { provider, id: "hidden-id", label: "Hidden" },
];

function registry(override: ProviderOverride = {}, models = nativeModels) {
  const client = createTestAgentClient(provider);
  client.fetchCatalog = vi.fn(async () => ({ models, modes: [] }));
  return buildProviderRegistry(createTestLogger(), {
    pluginProviders: {
      [provider]: {
        id: provider,
        label: "Ordinary",
        description: "Test provider",
        modes: [],
        defaultModeId: null,
        supportsExactMcpPreapproval: false,
        supportsLaunchWrap: false,
        createClient: () => client,
      },
    },
    providerOverrides: { [provider]: override },
  });
}

describe("registry model management", () => {
  test("changes display labels without changing IDs or native metadata", async () => {
    const entry = registry({ modelLabels: { "native-id": "Daily coding" } })[provider]!;
    const catalog = await entry.fetchCatalog({ scope: "global" });
    expect(catalog.models[0]).toMatchObject({
      id: "native-id",
      label: "Daily coding",
      isDefault: true,
    });
    expect(nativeModels[0]!.label).toBe("Native");
    expect((await entry.fetchRawCatalog!({ scope: "global" })).catalog.models[0]!.label).toBe(
      "Native",
    );
    expect(
      (await entry.createClient(createTestLogger()).fetchCatalog({ scope: "global" })).models[0],
    ).toMatchObject({ id: "native-id", label: "Daily coding" });
  });

  test("deduplicates native and additional models by stable ID, not display label", async () => {
    const entry = registry(
      {
        modelLabels: { "native-id": "Same label", "other-id": "Same label" },
        additionalModels: [
          { id: "native-id", label: "Override" },
          { id: "other-id", label: "Other" },
        ],
      },
      [...nativeModels, { ...nativeModels[0]!, label: "Duplicate" }],
    )[provider]!;
    const models = (await entry.fetchCatalog({ scope: "global" })).models;
    expect(models.map((model) => model.id)).toEqual(["native-id", "hidden-id", "other-id"]);
    expect(models.filter((model) => model.label === "Same label")).toHaveLength(2);
  });

  test("deduplicates discovered models even without additions", async () => {
    const entry = registry({}, [...nativeModels, nativeModels[0]!])[provider]!;
    expect((await entry.fetchCatalog({ scope: "global" })).models.map((model) => model.id)).toEqual(
      ["native-id", "hidden-id"],
    );
  });

  test("stable IDs do not accidentally read inherited label-map properties", async () => {
    const entry = registry({ modelLabels: {} }, [
      { provider, id: "constructor", label: "Native constructor" },
      { provider, id: "toString", label: "Native toString" },
    ])[provider]!;
    expect(
      (await entry.fetchCatalog({ scope: "global" })).models.map((model) => model.label),
    ).toEqual(["Native constructor", "Native toString"]);
  });

  test("excludes discovered and additional models on every refresh", async () => {
    const entry = registry({
      excludedModels: ["hidden-id", "added-id"],
      additionalModels: [{ id: "added-id", label: "Added", isDefault: true }],
    })[provider]!;
    for (let refresh = 0; refresh < 2; refresh++) {
      const models = (await entry.fetchCatalog({ scope: "global", force: true })).models;
      expect(models.map((model) => model.id)).toEqual(["native-id"]);
      expect(models[0]!.isDefault).toBe(true);
    }
  });

  test("excludes replacement models without rediscovering them", async () => {
    const entry = registry({
      models: [{ id: "configured-id", label: "Configured" }],
      excludedModels: ["configured-id"],
    })[provider]!;
    expect((await entry.fetchCatalog({ scope: "global" })).models).toEqual([]);
    expect(
      (await entry.createClient(createTestLogger()).fetchCatalog({ scope: "global" })).models,
    ).toEqual([]);
  });

  test("readding a model clears its exclusion and keeps its label and other models", async () => {
    const override = {
      modelLabels: { "hidden-id": "Remembered label" },
      excludedModels: ["hidden-id"],
      additionalModels: [{ id: "added-id", label: "Added" }],
    };
    expect(
      (await registry(override)[provider]!.fetchCatalog({ scope: "global" })).models,
    ).toHaveLength(2);
    const models = (
      await registry({ ...override, excludedModels: [] })[provider]!.fetchCatalog({
        scope: "global",
      })
    ).models;
    expect(models.map((model) => model.id)).toEqual(["native-id", "hidden-id", "added-id"]);
    expect(models[1]!.label).toBe("Remembered label");
  });

  test("provider tombstones prevent rediscovery until explicitly cleared", () => {
    expect(registry({ excluded: true })[provider]).toBeUndefined();
    expect(registry({ excluded: false, label: "Remembered" })[provider]!.label).toBe("Remembered");
    const builtin = buildProviderRegistry(createTestLogger(), {
      providerOverrides: { claude: { excluded: true } },
    });
    expect(builtin.claude).toBeUndefined();
  });

  test("an excluded derived provider is not recreated", () => {
    expect(
      buildProviderRegistry(createTestLogger(), {
        providerOverrides: {
          "ordinary-derived": { extends: "claude", label: "Derived", excluded: true },
        },
      })["ordinary-derived"],
    ).toBeUndefined();
  });

  test("excluding a builtin does not discard the configuration of profiles that inherit it", () => {
    const entries = buildProviderRegistry(createTestLogger(), {
      providerOverrides: {
        claude: { excluded: true, env: { KEEP: "yes" } },
        "ordinary-derived": { extends: "claude", label: "Derived" },
      },
    });
    expect(entries.claude).toBeUndefined();
    expect(entries["ordinary-derived"]!.configuration?.runtimeSettings?.env).toEqual({
      KEEP: "yes",
    });
  });
});
