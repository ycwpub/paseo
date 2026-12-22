import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  buildRuntimeSnapshot,
  mergeSecrets,
  publicTargets,
  saveAggregatorConfig,
  loadAggregatorConfig,
  loadSecrets,
  saveSecrets,
} from "./store.js";
import { defaultAggregatorConfig } from "./routing.js";
import { buildLegacyImport } from "./import-existing.js";

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});
async function tempDir() {
  const d = await mkdtemp(path.join(tmpdir(), "agg-store-"));
  dirs.push(d);
  return d;
}

describe("secrets", () => {
  it("merges only non-empty new values and keeps old ones", () => {
    const merged = mergeSecrets({ ark: "old" }, { ark: "new", ferry: "f", blank: "" });
    expect(merged).toEqual({ ark: "new", ferry: "f" });
    expect(mergeSecrets({ ark: "old" }, { ark: "   " })).toEqual({ ark: "old" });
  });

  it("round-trips config and secrets through private files", async () => {
    const dir = await tempDir();
    const config = defaultAggregatorConfig();
    saveAggregatorConfig(dir, config);
    saveSecrets(dir, { ark: "secret-key" });
    expect(await loadAggregatorConfig(dir)).toEqual(config);
    expect(await loadSecrets(dir)).toEqual({ ark: "secret-key" });
  });

  it("embeds resolved secrets only in runtime snapshot and masks public targets", () => {
    const config = defaultAggregatorConfig();
    const secrets = {
      ark: "super-secret",
      ferry: "ferry-token",
      "aggregator-access-key": "agg-key",
    };
    const runtime = buildRuntimeSnapshot(config, secrets);
    expect(runtime.mode).toBe("local");
    expect(runtime.accessKey).toBe("agg-key");
    const arkTarget = runtime.targets.find((t) => t.id === "ark");
    expect(arkTarget?.auth).toMatchObject({ type: "bearer", secret: "super-secret" });

    const pub = publicTargets(config, secrets);
    const arkPub = pub.find((t) => t.id === "ark")!;
    expect(arkPub).not.toHaveProperty("secret");
    expect(arkPub.secretConfigured).toBe(true);

    const noSecret = publicTargets(config, {}).find((t) => t.id === "ark")!;
    expect(noSecret.secretConfigured).toBe(false);
  });

  it("embeds envKey credentials resolved by the service as a runtime fallback", () => {
    const config = defaultAggregatorConfig();
    const ark = config.targets.find((t) => t.id === "ark")!;
    ark.auth = { type: "bearer", envKey: "TEST_AGG_ENV_KEY" };
    const runtime = buildRuntimeSnapshot(config, {}, undefined, {
      TEST_AGG_ENV_KEY: "  from-login-shell  ",
    });
    expect(runtime.targets.find((t) => t.id === "ark")?.auth).toEqual({
      type: "bearer",
      secret: "from-login-shell",
      envKey: "TEST_AGG_ENV_KEY",
    });
  });

  it("forwards per-model priority into the runtime modelConfigs", () => {
    const config = defaultAggregatorConfig();
    config.targets[1]!.models = [{ endpoint: "ep-one", priority: 120 }];
    const runtime = buildRuntimeSnapshot(config, {});
    expect(runtime.targets.find((t) => t.id === "ark")?.modelConfigs).toEqual({
      "ep-one": { priority: 120 },
    });
  });

  it("forwards downstream source priority into runtime targets for inherited model priority", () => {
    const config = defaultAggregatorConfig();
    config.targets[1]!.match = { enabled: true, match: "prefix", pattern: "ark-", priority: 200 };
    expect(
      buildRuntimeSnapshot(config, {}).targets.map((target) => [target.id, target.sourcePriority]),
    ).toEqual([
      ["ferry", 100],
      ["ark", 200],
    ]);

    const legacy = defaultAggregatorConfig();
    delete legacy.targets[1]!.match;
    legacy.routes = [
      {
        id: "r-ark",
        name: "ark",
        enabled: true,
        match: "prefix",
        pattern: "ark-",
        priority: 150,
        targetId: "ark",
      },
    ];
    expect(
      buildRuntimeSnapshot(legacy, {}).targets.find((target) => target.id === "ark")
        ?.sourcePriority,
    ).toBe(150);

    const withoutPriority = defaultAggregatorConfig();
    delete withoutPriority.targets[1]!.match;
    expect(
      buildRuntimeSnapshot(withoutPriority, {}).targets.find((target) => target.id === "ark")
        ?.sourcePriority,
    ).toBe(100);
  });

  it("normalizes supported wire API arrays and legacy values in the runtime snapshot", () => {
    const config = defaultAggregatorConfig();
    const first = config.targets[0]!;
    delete first.wireApi;
    delete first.wireApis;
    const second = config.targets[1]!;
    second.wireApi = "messages";
    delete second.wireApis;
    const runtime = buildRuntimeSnapshot(config, {});
    expect(runtime.targets.find((t) => t.id === first.id)).toMatchObject({
      wireApi: "responses",
      wireApis: ["responses"],
    });
    expect(runtime.targets.find((t) => t.id === second.id)).toMatchObject({
      wireApi: "messages",
      wireApis: ["messages"],
    });
  });

  it("keeps multiple supported wire APIs in the runtime snapshot", () => {
    const config = defaultAggregatorConfig();
    config.targets[0]!.wireApis = ["responses", "messages"];
    const runtime = buildRuntimeSnapshot(config, {});
    expect(runtime.targets.find((t) => t.id === config.targets[0]!.id)).toMatchObject({
      wireApi: "responses",
      wireApis: ["responses", "messages"],
    });
  });

  it("resolves the quota coordinator secret only into the runtime snapshot", () => {
    const config = {
      ...defaultAggregatorConfig(),
      quota: {
        enabled: true,
        maxWaitMs: 60_000,
        safetyRatio: 0.85,
        outputReserveTokens: 4096,
        groups: [{ id: "g1", name: "Ark 额度", tpm: 100_000 }],
        coordinatorUrl: "http://10.0.0.2:8792/",
        coordinatorSecretRef: "quota-secret",
      },
    };
    const runtime = buildRuntimeSnapshot(config, { "quota-secret": "shared-secret" });
    expect(runtime.quota).toMatchObject({
      enabled: true,
      coordinatorUrl: "http://10.0.0.2:8792",
      coordinatorSecret: "shared-secret",
      coordinatorFallbackLocal: true,
    });
    expect(JSON.stringify(config)).not.toContain("shared-secret");
  });

  it("forwards per-model dynamic concurrency policy into the runtime target snapshot", () => {
    const base = defaultAggregatorConfig();
    const dynamicConcurrency = {
      enabled: true,
      updateIntervalMs: 1_800_000,
      windowMs: 3_600_000,
      percentile: 95,
      tiers: [
        { usageRatePercent: 10, concurrency: 5 },
        { usageRatePercent: 30, concurrency: 2 },
        { usageRatePercent: 100, concurrency: 1 },
      ],
    };
    const targets = base.targets.map((target) =>
      target.id === "ark"
        ? Object.assign({}, target, {
            models: [{ endpoint: "ep-dyn", maxConcurrency: 3, dynamicConcurrency }],
          })
        : target,
    );
    const config = {
      ...base,
      targets,
      quota: {
        enabled: true,
        concurrencyEnabled: true,
        maxWaitMs: 60_000,
        safetyRatio: 0.85,
        outputReserveTokens: 4096,
        groups: [],
      },
    };
    const runtime = buildRuntimeSnapshot(config, {});
    const ark = runtime.targets.find((target) => target.id === "ark") as {
      modelDynamicConcurrency?: Record<string, unknown>;
    };
    expect(ark?.modelDynamicConcurrency).toEqual({ "ep-dyn": dynamicConcurrency });
    expect(runtime.quota).not.toHaveProperty("dynamicConcurrency");
  });
});

describe("buildLegacyImport", () => {
  it("projects ark-models.json and ark.key into config + secrets", async () => {
    const home = await tempDir();
    const legacy = path.join(home, ".codex-model-aggregator");
    await mkdir(legacy, { recursive: true });
    await writeFile(
      path.join(legacy, "ark-models.json"),
      JSON.stringify({
        models: [{ alias: "ark/deepseek-x", model: "ep-123", name: "DeepSeek X" }, "ep-456"],
      }),
    );
    await writeFile(path.join(legacy, "ark.key"), "legacy-key-123\n");

    process.env.AGGREGATOR_LEGACY_DIR = legacy;
    try {
      const imported = await buildLegacyImport(home);
      expect(imported.secrets.ark).toBe("legacy-key-123");
      expect(imported.modelCount).toBe(2);
      const aliasRoute = imported.config.routes.find((r) => r.pattern === "ark/deepseek-x");
      expect(aliasRoute).toMatchObject({ targetId: "ark", modelOverride: "ep-123" });
      const epRoute = imported.config.routes.find((r) => r.modelOverride === "ep-456");
      expect(epRoute?.pattern).toBe("ark/ep-456");
      // Generic prefix conditions now live on targets.
      const ferry = imported.config.targets.find((target) => target.id === "ferry");
      expect(ferry?.match).toMatchObject({ enabled: true, match: "prefix", pattern: "ferry-" });
      const ark = imported.config.targets.find((target) => target.id === "ark");
      expect(ark?.match?.pattern).toBe("ark-");
      expect(ark?.baseUrl).toBe("https://ark-cn-beijing.bytedance.net/api");
    } finally {
      delete process.env.AGGREGATOR_LEGACY_DIR;
    }
  });
});
