import { describe, expect, it } from "vitest";
import { ArkConnectionSchema } from "./ark-models.js";
import * as normalization from "./ark-model-normalization.js";

function connection(id: string, patch: Record<string, unknown> = {}) {
  return ArkConnectionSchema.parse({
    id,
    endpoint: "ep-Model",
    api_key: "KEY",
    agents: ["codex", "opencode"],
    base_url: "https://EXAMPLE.com/API/v1/",
    ...patch,
  });
}

describe("provider identity", () => {
  it("normalizes URL host and trailing slash without folding path case", () => {
    expect(normalization.normalizeArkBaseUrl("https://EXAMPLE.com:443/API/v1///")).toBe(
      "https://example.com/API/v1",
    );
    expect(normalization.normalizeArkBaseUrl("http://[::1]:8080/")).toBe("http://[::1]:8080");
  });

  it("treats legacy Ark /api/v3 as the same service as the shared /api prefix", () => {
    const legacy = connection("ark-a", {
      base_url: "https://ark-cn-beijing.bytedance.net/api/v3",
      wire_api: "responses",
    });
    const shared = connection("ark-b", {
      base_url: "https://ark-cn-beijing.bytedance.net/api",
      wire_api: "responses",
    });
    expect(normalization.arkConnectionIdentity(shared)).toBe(
      normalization.arkConnectionIdentity(legacy),
    );
    expect(
      normalization.arkConnectionIdentity(
        connection("ark-c", {
          base_url: "https://ark-cn-beijing.bytedance.net/api",
          wire_api: "messages",
        }),
      ),
    ).not.toBe(normalization.arkConnectionIdentity(shared));
    expect(normalization.normalizeArkConnection(shared).base_url).toBe(shared.base_url);
  });

  it("excludes labels, model IDs and bindings from the dedup key", () => {
    const original = connection("ark-a");
    expect(normalization.arkConnectionIdentity(original)).toBe(
      normalization.arkConnectionIdentity(
        connection("ark-b", {
          base_url: "https://example.com/API/v1",
          endpoint: "other",
          name: "Changed",
          providerName: "Renamed",
          agents: [],
        }),
      ),
    );
    for (const patch of [
      { api_key: "OTHER_KEY" },
      { wire_api: "messages" },
      { base_url: "https://example.com/api/v1" },
    ]) {
      expect(normalization.arkConnectionIdentity(connection("ark-c", patch))).not.toBe(
        normalization.arkConnectionIdentity(original),
      );
    }
  });
});

describe("legacy normalization", () => {
  it.each(["ark-a", "ark-old"])("discards saved local gateway identity for %s", (providerId) => {
    const original = connection("ark-a", {
      legacyAliases: { connectionIds: ["ark-old"] },
      defaultModelId: "stable",
      models: {
        stable: {
          endpoint: "ep-deepseek",
          name: "DeepSeek 展示名",
          metadata: {
            model: providerId + "/ep-deepseek",
            source: "response",
            contextWindow: 128000,
            inputModalities: ["text"],
            reasoningEfforts: ["low", "high"],
          },
          agentSettings: { claude: { proxy: { mode: "local" } } },
        },
        other: {
          endpoint: "ep-other",
          metadata: { model: "other-provider/ep-other", source: "response" },
        },
      },
    });
    const before = structuredClone(original);
    const normalized = normalization.normalizeArkConnection(original);
    expect(normalized.models.stable.metadata).toEqual({
      source: "response",
      contextWindow: 128000,
      inputModalities: ["text"],
      reasoningEfforts: ["low", "high"],
    });
    expect(normalized.metadata?.model).toBeUndefined();
    expect(normalized.models.stable.name).toBe("DeepSeek 展示名");
    expect(normalized.models.other.metadata).toEqual(original.models!.other.metadata);
    expect(original).toEqual(before);
    expect(normalization.normalizeArkConnection(normalized)).toEqual(normalized);
  });

  it("clears gateway identity from legacy single-model metadata", () => {
    const original = connection("ark-a", {
      metadata: { model: "ark-a/ep-Model", source: "response", inputModalities: ["text"] },
    });
    const normalized = normalization.normalizeArkConnection(original);
    expect(normalized.metadata).toEqual({ source: "response", inputModalities: ["text"] });
    expect(normalized.models["ep-Model"].metadata).toEqual(normalized.metadata);
  });

  it("retains mapped historical defaults for two-model aliases after repeated normalization", () => {
    const originals = {
      "ark-a": connection("ark-a", {
        models: { first: { endpoint: "First" }, second: { endpoint: "Second" } },
        defaultModelId: "first",
      }),
      "ark-z": connection("ark-z", {
        models: { oldFirst: { endpoint: "First" }, oldSecond: { endpoint: "Second" } },
        defaultModelId: "oldSecond",
      }),
    };
    const result = normalization.normalizeArkConnections(originals);
    const refs = result.connections["ark-a"].legacyAliases.modelRefs!;
    for (const providerId of [undefined, "ark-z-codex", "ark-z-opencode"]) {
      expect(refs).toContainEqual(
        expect.objectContaining({
          connectionId: "ark-z",
          ...(providerId ? { providerId } : {}),
          modelId: providerId === "ark-z-opencode" ? "paseo-ark/oldSecond" : "oldSecond",
          targetModelId: "second",
          isDefault: true,
        }),
      );
    }
    expect(normalization.normalizeArkConnections(result.connections)).toEqual(result);
    const parsed = ArkConnectionSchema.parse(result.connections["ark-a"]);
    expect(parsed.legacyAliases!.modelRefs).toEqual(refs);
  });
  it("projects legacy fields into a stable model and explicit reference aliases", () => {
    const old = connection("ark-a", {
      name: "Legacy model",
      contextWindow: 32000,
      metadata: { model: "Model" },
    });
    const normalized = normalization.normalizeArkConnection(old);
    expect(normalized.models).toEqual({
      "ep-Model": {
        endpoint: "ep-Model",
        name: "Legacy model",
        contextWindow: 32000,
        metadata: { model: "Model" },
        agents: ["codex", "opencode"],
      },
    });
    expect(normalized.defaultModelId).toBe("ep-Model");
    expect(normalized.legacyAliases).toMatchObject({
      connectionIds: ["ark-a"],
      providerIds: ["ark-a-codex", "ark-a-opencode"],
    });
    expect(normalized.legacyAliases?.modelRefs).toContainEqual({
      connectionId: "ark-a",
      providerId: "ark-a-opencode",
      agent: "opencode",
      modelId: "paseo-ark/ep-Model",
      targetModelId: "ep-Model",
    });
    expect(normalization.normalizeArkConnection(normalized)).toEqual(normalized);
    expect(old.base_url).toBe("https://EXAMPLE.com/API/v1/");
  });

  it("treats an explicit empty models record as authoritative", () => {
    const normalized = normalization.normalizeArkConnection(
      connection("ark-empty", { models: {}, defaultModelId: "stale" }),
    );
    expect(normalized.models).toEqual({});
    expect(normalized.endpoint).toBe("");
    expect(normalized.defaultModelId).toBeUndefined();
    expect(normalized.name).toBeUndefined();
    expect(normalized.metadata).toBeUndefined();
  });

  it("maps OpenCode prefixed local IDs and endpoint aliases through connection migration", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", {
        models: { canonical: { endpoint: "Raw.Model" } },
      }),
      "ark-z": connection("ark-z", {
        models: { retained: { endpoint: "Raw.Model" } },
      }),
    });
    for (const modelId of ["retained", "paseo-ark/retained", "paseo-ark/Raw.Model"]) {
      expect(result.references.modelRefs).toContainEqual({
        connectionId: "ark-z",
        providerId: "ark-z-opencode",
        agent: "opencode",
        modelId,
        targetConnectionId: "ark-a",
        targetModelId: "canonical",
        isDefault: true,
      });
    }
    expect(normalization.normalizeArkConnections(result.connections)).toEqual(result);
  });

  it("projects the chosen default while preserving stable local IDs and independent labels", () => {
    const normalized = normalization.normalizeArkConnection(
      connection("ark-a", {
        name: "Stale",
        providerName: "Provider label",
        defaultModelId: "second",
        models: {
          first: { endpoint: "Model/A", name: "First" },
          second: { endpoint: "model/A", name: "Second", agents: ["claude"], contextWindow: 42000 },
        },
      }),
    );
    expect(normalized.defaultModelId).toBe("second");
    expect(normalized.endpoint).toBe("model/A");
    expect(normalized.name).toBe("Second");
    expect(normalized.providerName).toBe("Provider label");
    expect(normalized.contextWindow).toBe(42000);
    expect(normalized.models.first.agents).toEqual(["codex", "opencode"]);
  });

  it("chooses a deterministic default when a modern reference is missing", () => {
    const normalized = normalization.normalizeArkConnection(
      connection("ark-a", {
        models: { z: { endpoint: "Z" }, a: { endpoint: "A" } },
        defaultModelId: "gone",
      }),
    );
    expect(normalized.defaultModelId).toBe("a");
    expect(normalized.endpoint).toBe("A");
  });

  it.each(["raw", "other"])(
    "rejects duplicate same-provider endpoints with local ID %s deterministically",
    (localId) => {
      const original = connection("ark-a", {
        defaultModelId: localId,
        models: {
          [localId]: {
            endpoint: "raw",
            name: "Default model",
            contextWindow: 32000,
            metadata: { model: "Canonical", inputModalities: ["text"] },
            agents: ["codex"],
          },
          alias: {
            endpoint: "raw",
            name: "Conflicting model",
            contextWindow: 64000,
            metadata: { model: "Other", inputModalities: ["image"] },
            agents: ["claude"],
          },
        },
        legacyAliases: {
          modelRefs: [{ connectionId: "ark-a", modelId: "previous", targetModelId: localId }],
        },
      });
      const snapshot = structuredClone(original);
      const reversed = {
        ...original,
        models: Object.fromEntries(Object.entries(original.models!).toReversed()),
      };
      const message = `Duplicate model endpoint "raw" in connection "ark-a": "alias", "${localId}"`;
      for (const input of [original, reversed]) {
        expect(() => normalization.normalizeArkConnection(input)).toThrow(message);
        expect(() => normalization.normalizeArkConnections({ "ark-a": input })).toThrow(message);
      }
      expect(original).toEqual(snapshot);
    },
  );

  it("keeps same-provider case-distinct endpoints idempotent", () => {
    const original = connection("ark-a", {
      models: { raw: { endpoint: "raw" }, alias: { endpoint: "Raw" } },
      defaultModelId: "raw",
    });
    const normalized = normalization.normalizeArkConnection(original);
    expect(Object.keys(normalized.models)).toEqual(["alias", "raw"]);
    expect(normalized.defaultModelId).toBe("raw");
    expect(normalization.normalizeArkConnection(normalized)).toEqual(normalized);
  });
});

describe("connection grouping", () => {
  it("uses explicit legacy agents before guessing provider suffixes", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", {
        legacyAliases: {
          providerIds: ["custom-claude"],
          modelRefs: [
            {
              connectionId: "ark-old",
              providerId: "custom-claude",
              modelId: "unspecified-agent",
              targetModelId: "ep-Model",
            },
            {
              connectionId: "ark-old",
              providerId: "custom-claude",
              agent: "codex",
              modelId: "old-model",
              targetModelId: "ep-Model",
            },
          ],
        },
      }),
    });
    expect(result.references.providerIds["custom-claude"]).toBe("ark-a-codex");
    expect(normalization.normalizeArkConnections(result.connections).references).toEqual(
      result.references,
    );
  });

  it("prioritizes stable model ids over overlapping raw endpoint aliases", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", {
        models: { a: { endpoint: "b" }, b: { endpoint: "c" } },
      }),
    });
    expect(result.connections["ark-a"].models).toEqual({
      a: { endpoint: "b", agents: ["codex", "opencode"] },
      b: { endpoint: "c", agents: ["codex", "opencode"] },
    });
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-a",
      modelId: "b",
      targetConnectionId: "ark-a",
      targetModelId: "b",
    });
    for (const ref of result.references.modelRefs.filter((candidate) => candidate.modelId === "b"))
      expect(ref.targetModelId).toBe("b");
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-a",
      providerId: "ark-a-opencode",
      agent: "opencode",
      modelId: "paseo-ark/b",
      targetConnectionId: "ark-a",
      targetModelId: "b",
    });
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-a",
      modelId: "c",
      targetConnectionId: "ark-a",
      targetModelId: "b",
    });
    expect(normalization.normalizeArkConnections(result.connections)).toEqual(result);
  });

  it("retains the incoming selected default when the canonical provider was empty", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", { models: {}, agents: [] }),
      "ark-b": connection("ark-b", {
        models: { a: { endpoint: "First" }, z: { endpoint: "Selected" } },
        defaultModelId: "z",
      }),
    });
    expect(result.connections["ark-a"].defaultModelId).toBe("z");
    expect(result.connections["ark-a"].endpoint).toBe("Selected");
  });

  it("maps agent-local stable model IDs as well as raw legacy model references", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", {
        models: { stable: { endpoint: "Raw.Model", agents: ["codex", "opencode"] } },
      }),
    });
    for (const agent of ["codex", "opencode"]) {
      expect(result.references.modelRefs).toContainEqual({
        connectionId: "ark-a",
        providerId: `ark-a-${agent}`,
        agent,
        modelId: "stable",
        targetConnectionId: "ark-a",
        targetModelId: "stable",
      });
    }
  });

  it("retains existing canonical model IDs and defaults through label-only changes", () => {
    const old = connection("ark-a", {
      providerName: "Original",
      models: { stable: { endpoint: "Model", name: "Original model" } },
      defaultModelId: "stable",
    });
    const renamed = {
      ...old,
      providerName: "Renamed",
      models: { stable: { ...old.models!.stable, name: "Renamed model" } },
    };
    const before = normalization.normalizeArkConnections({ "ark-a": old });
    const after = normalization.normalizeArkConnections({ "ark-a": renamed });
    expect(Object.keys(after.connections)).toEqual(Object.keys(before.connections));
    expect(Object.keys(after.connections["ark-a"].models)).toEqual(["stable"]);
    expect(after.references).toEqual(before.references);
    expect(after.connections["ark-a"].providerName).toBe("Renamed");
    expect(after.connections["ark-a"].name).toBe("Renamed model");
  });

  it("merges equivalent connections deterministically and maps every old reference", () => {
    const a = connection("ark-a", {
      providerName: "Canonical",
      name: "Canonical model",
      agents: ["codex"],
      endpoint: "ep-One",
    });
    const b = connection("ark-b", {
      providerName: "Other name",
      name: "Other model name",
      agents: ["claude"],
      endpoint: "ep-One",
      base_url: "https://example.com/API/v1",
    });
    const c = connection("ark-c", { name: "Second model", endpoint: "ep-Two" });
    const result = normalization.normalizeArkConnections({ "ark-c": c, "ark-b": b, "ark-a": a });
    expect(Object.keys(result.connections)).toEqual(["ark-a"]);
    expect(result.connections["ark-a"].providerName).toBe("Canonical");
    expect(Object.keys(result.connections["ark-a"].models)).toEqual(["ep-One", "ep-Two"]);
    expect(result.connections["ark-a"].models["ep-One"].name).toBe("Canonical model");
    expect(result.connections["ark-a"].models["ep-One"].agents).toEqual(["codex", "claude"]);
    expect(result.references.connectionIds).toEqual({
      "ark-a": "ark-a",
      "ark-b": "ark-a",
      "ark-c": "ark-a",
    });
    expect(result.references.providerIds["ark-b-claude"]).toBe("ark-a-claude");
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-b",
      providerId: "ark-b-claude",
      agent: "claude",
      modelId: "ep-One",
      targetConnectionId: "ark-a",
      targetModelId: "ep-One",
      isDefault: true,
    });
    expect(result.conflicts).toContainEqual({
      kind: "provider-name",
      connectionId: "ark-a",
      sourceConnectionId: "ark-b",
      canonicalName: "Canonical",
      conflictingName: "Other name",
    });
    expect(result.conflicts).toContainEqual({
      kind: "model-name",
      connectionId: "ark-a",
      sourceConnectionId: "ark-b",
      modelId: "ep-One",
      canonicalName: "Canonical model",
      conflictingName: "Other model name",
    });
    expect(normalization.normalizeArkConnections({ "ark-a": a, "ark-b": b, "ark-c": c })).toEqual(
      result,
    );
    const repeated = normalization.normalizeArkConnections(result.connections);
    expect(repeated.connections).toEqual(result.connections);
    expect(repeated.references).toEqual(result.references);
    expect(repeated.conflicts).toEqual([]);
  });

  it("reports duplicate endpoint configuration conflicts while preserving canonical values", () => {
    const a = connection("ark-a", {
      models: {
        stable: {
          endpoint: "ep-One",
          name: "Canonical model",
          contextWindow: 32000,
          metadata: { model: "Canonical", inputModalities: ["text"], reasoningEfforts: ["low"] },
          agents: ["codex"],
        },
      },
      defaultModelId: "stable",
    });
    const b = connection("ark-b", {
      models: {
        renamed: {
          endpoint: "ep-One",
          name: "Other model",
          contextWindow: 64000,
          metadata: {
            model: "Other",
            inputModalities: ["text", "image"],
            reasoningEfforts: ["high"],
          },
          agents: ["claude"],
        },
      },
    });
    const result = normalization.normalizeArkConnections({ "ark-b": b, "ark-a": a });
    expect(result.conflicts).toEqual([
      {
        kind: "model-name",
        connectionId: "ark-a",
        sourceConnectionId: "ark-b",
        modelId: "stable",
        canonicalName: "Canonical model",
        conflictingName: "Other model",
      },
      {
        kind: "model-context-window",
        connectionId: "ark-a",
        sourceConnectionId: "ark-b",
        modelId: "stable",
        canonicalContextWindow: 32000,
        conflictingContextWindow: 64000,
      },
      {
        kind: "model-metadata",
        connectionId: "ark-a",
        sourceConnectionId: "ark-b",
        modelId: "stable",
        canonicalMetadata: a.models!.stable.metadata,
        conflictingMetadata: b.models!.renamed.metadata,
      },
    ]);
    const canonical = result.connections["ark-a"];
    expect(canonical.models).toEqual({
      stable: { ...a.models!.stable, agents: ["codex", "claude"] },
    });
    expect(canonical.defaultModelId).toBe("stable");
    expect(canonical.contextWindow).toBe(32000);
    expect(canonical.metadata).toEqual(a.models!.stable.metadata);
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-b",
      modelId: "renamed",
      targetConnectionId: "ark-a",
      targetModelId: "stable",
      isDefault: true,
    });
    expect(normalization.normalizeArkConnections({ "ark-a": a, "ark-b": b })).toEqual(result);
    expect(normalization.normalizeArkConnections(result.connections).conflicts).toEqual([]);
    expect(b.models!.renamed.contextWindow).toBe(64000);
  });

  it.each([
    [{ model: "One" }, { model: "Two" }],
    [{ contextWindow: 32000 }, { contextWindow: 64000 }],
    [{ source: "manual" }, { source: "response" }],
    [{ inputModalities: ["text"] }, { inputModalities: ["text", "image"] }],
    [{ reasoningEfforts: ["low"] }, { reasoningEfforts: ["high"] }],
    [{ model: "One" }, { model: "One", inputModalities: ["image"] }],
  ])("reports metadata-only conflicts for %j and %j", (canonicalMetadata, conflictingMetadata) => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", { metadata: canonicalMetadata }),
      "ark-b": connection("ark-b", { metadata: conflictingMetadata }),
    });
    expect(result.conflicts).toEqual([
      {
        kind: "model-metadata",
        connectionId: "ark-a",
        sourceConnectionId: "ark-b",
        modelId: "ep-Model",
        canonicalMetadata,
        conflictingMetadata,
      },
    ]);
    expect(result.connections["ark-a"].models["ep-Model"].metadata).toEqual(canonicalMetadata);
  });

  it("does not report equal context windows or structurally equal metadata as conflicts", () => {
    const metadata = {
      model: "One",
      inputModalities: ["text", "image"],
      reasoningEfforts: ["low", "high"],
    };
    const a = connection("ark-a", { contextWindow: 32000, metadata });
    const b = connection("ark-b", {
      contextWindow: 32000,
      metadata: {
        reasoningEfforts: [...metadata.reasoningEfforts],
        inputModalities: [...metadata.inputModalities],
        model: metadata.model,
      },
    });
    const result = normalization.normalizeArkConnections({ "ark-a": a, "ark-b": b });
    expect(result.conflicts).toEqual([]);
    expect(result.connections["ark-a"].metadata).toEqual(metadata);
  });

  it.each(["ark-a", "ark-b"])(
    "does not report omitted optional values as conflicts when only %s has them",
    (configuredId) => {
      const patch = { contextWindow: 32000, metadata: { inputModalities: ["image"] } };
      const result = normalization.normalizeArkConnections({
        "ark-a": connection("ark-a", configuredId === "ark-a" ? patch : {}),
        "ark-b": connection("ark-b", configuredId === "ark-b" ? patch : {}),
      });
      expect(result.conflicts).toEqual([]);
      expect(result.connections["ark-a"].models["ep-Model"]).toMatchObject(patch);
    },
  );

  it("keeps case-distinct models and distinct credentials/protocols/path case independent", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a"),
      "ark-b": connection("ark-b", { endpoint: "ep-model" }),
      "ark-c": connection("ark-c", { api_key: "OTHER" }),
      "ark-d": connection("ark-d", { wire_api: "messages" }),
      "ark-e": connection("ark-e", { base_url: "https://example.com/api/v1" }),
    });
    expect(Object.keys(result.connections)).toEqual(["ark-a", "ark-c", "ark-d", "ark-e"]);
    expect(Object.keys(result.connections["ark-a"].models)).toEqual(["ep-Model", "ep-model"]);
  });

  it("preserves explicit model IDs, remaps duplicate endpoints and handles local ID collisions", () => {
    const a = connection("ark-a", {
      models: { local: { endpoint: "Model/A", name: "A" } },
      defaultModelId: "local",
    });
    const b = connection("ark-b", {
      models: {
        renamed: { endpoint: "Model/A", name: "A" },
        local: { endpoint: "Model/B", name: "B" },
      },
    });
    const result = normalization.normalizeArkConnections({ "ark-b": b, "ark-a": a });
    const models = result.connections["ark-a"].models;
    expect(models.local.endpoint).toBe("Model/A");
    const secondId = Object.keys(models).find((id) => models[id].endpoint === "Model/B");
    expect(secondId).toBeDefined();
    expect(secondId).not.toBe("local");
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-b",
      modelId: "renamed",
      targetConnectionId: "ark-a",
      targetModelId: "local",
    });
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-b",
      modelId: "local",
      targetConnectionId: "ark-a",
      targetModelId: secondId,
      isDefault: true,
    });
  });

  it("rejects mismatched record keys outside normalization-free wire schemas", () => {
    expect(() =>
      normalization.normalizeArkConnections({ "ark-wrong": connection("ark-a") }),
    ).toThrow("record key");
  });

  it("includes previously persisted connection/provider/model aliases in downstream mapping", () => {
    const result = normalization.normalizeArkConnections({
      "ark-a": connection("ark-a", {
        legacyAliases: {
          connectionIds: ["ark-previous"],
          providerIds: ["ark-previous-codex"],
          modelRefs: [
            {
              connectionId: "ark-previous",
              providerId: "ark-previous-codex",
              agent: "codex",
              modelId: "old-model",
              targetModelId: "ep-Model",
            },
          ],
        },
      }),
    });
    expect(result.references.connectionIds["ark-previous"]).toBe("ark-a");
    expect(result.references.providerIds["ark-previous-codex"]).toBe("ark-a-codex");
    expect(result.references.modelRefs).toContainEqual({
      connectionId: "ark-previous",
      providerId: "ark-previous-codex",
      agent: "codex",
      modelId: "old-model",
      targetConnectionId: "ark-a",
      targetModelId: "ep-Model",
    });
  });
});
