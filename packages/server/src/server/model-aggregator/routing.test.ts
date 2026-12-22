import { describe, expect, it } from "vitest";
import {
  buildUpstreamUrl,
  defaultAggregatorConfig,
  effectiveRoutes,
  explainRoute,
  orderedRoutes,
  resolveRoute,
  routeMatchesModel,
  validateAggregatorConfig,
  wildcardToRegExp,
} from "./routing.js";

const base = defaultAggregatorConfig();
const legacyRoute = {
  id: "route_legacy",
  name: "Legacy",
  enabled: true,
  match: "prefix" as const,
  pattern: "ferry-",
  priority: 100,
  targetId: "ferry",
};

describe("validateAggregatorConfig", () => {
  it("accepts the default config with source types, target matches and ark base without /v3", () => {
    expect(() => validateAggregatorConfig(base)).not.toThrow();
    expect(base.routes).toEqual([]);
    expect(base.targets.find((target) => target.id === "ferry")?.sourceType).toBe("ferry");
    expect(base.targets.find((target) => target.id === "ferry")?.match?.pattern).toBe("ferry-");
    expect(base.targets.find((target) => target.id === "ferry")?.wireApi).toBe("responses");
    expect(base.targets.find((target) => target.id === "ferry")?.wireApis).toEqual([
      "responses",
      "chat_completions",
      "messages",
    ]);
    const ark = base.targets.find((target) => target.id === "ark");
    expect(ark?.sourceType).toBe("ark");
    expect(ark?.baseUrl).toBe("https://ark-cn-beijing.bytedance.net/api");
    expect(ark?.wireApi).toBe("responses");
    expect(ark?.wireApis).toEqual(["responses", "chat_completions", "messages"]);
    expect(ark?.modelMapping?.prefix).toBe("ark-");
    expect(ark?.match?.pattern).toBe("ark-");
  });

  it("accepts non-loopback listen hosts and rejects malformed hosts", () => {
    expect(validateAggregatorConfig({ ...base, host: "0.0.0.0" }).host).toBe("0.0.0.0");
    expect(() => validateAggregatorConfig({ ...base, host: "bad host" })).toThrow(/监听地址/u);
  });

  it("requires a remote url when mode is remote", () => {
    expect(() => validateAggregatorConfig({ ...base, mode: "remote" })).toThrow(/远端地址/u);
    expect(
      validateAggregatorConfig({
        ...base,
        mode: "remote",
        remote: { url: "http://10.0.0.2:8791" },
      }).remote?.url,
    ).toBe("http://10.0.0.2:8791");
  });

  it("rejects duplicate target ids", () => {
    const config = { ...base, targets: [base.targets[0], base.targets[0]] };
    expect(() => validateAggregatorConfig(config)).toThrow(/目标 ID 重复/);
  });

  it("rejects routes pointing at missing targets", () => {
    const config = { ...base, routes: [{ ...legacyRoute, targetId: "nope" }] };
    expect(() => validateAggregatorConfig(config)).toThrow(/引用的转发目标已删除/);
  });

  it("rejects a default target that does not exist", () => {
    expect(() => validateAggregatorConfig({ ...base, defaultTargetId: "missing" })).toThrow(
      /默认转发目标/,
    );
  });

  it("rejects credentials embedded in base url", () => {
    const config = {
      ...base,
      targets: [{ ...base.targets[0], baseUrl: "http://u:p@127.0.0.1:8790/v1" }],
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/内嵌凭据/);
  });

  it("rejects a target pointing back at the aggregator port", () => {
    const config = {
      ...base,
      port: 8791,
      targets: [{ ...base.targets[0], baseUrl: "http://127.0.0.1:8791/v1" }],
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/转发循环/);
  });

  it("rejects wildcard target match patterns without a star", () => {
    const config = {
      ...base,
      targets: [
        {
          ...base.targets[0]!,
          match: { enabled: true, match: "wildcard" as const, pattern: "ferry" },
        },
      ],
      routes: [],
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/必须包含/);
  });

  it("rejects invalid http schemes", () => {
    const config = { ...base, targets: [{ ...base.targets[0], baseUrl: "ftp://127.0.0.1/x" }] };
    expect(() => validateAggregatorConfig(config)).toThrow(/http\/https/);
  });

  it("rejects legacy /v3 ark base URLs and modelsUrl on ark targets", () => {
    const legacyArk = {
      ...base,
      targets: [
        {
          ...base.targets[1]!,
          baseUrl: "https://ark.example/api/v3",
        },
      ],
    };
    expect(() => validateAggregatorConfig(legacyArk)).toThrow(/\/v3/);

    const modelsUrlArk = {
      ...base,
      targets: [
        {
          ...base.targets[1]!,
          modelsUrl: "https://ark.example/api/v3/models",
        },
      ],
    };
    expect(() => validateAggregatorConfig(modelsUrlArk)).toThrow(/模型列表/);
  });

  it("accepts structured ark models with quotas, concurrency and reasoning levels", () => {
    const config = {
      ...base,
      targets: [
        {
          ...base.targets[1]!,
          models: [
            {
              endpoint: "ep-20261214193227-fjkqw",
              modelName: "deepseek-v4-1-flash-261214",
              displayName: "DeepSeek V4.1 Flash",
              contextWindow: 200_000,
              tokensPerMinute: 120_000,
              maxConcurrency: 4,
              reasoningEfforts: ["low", "medium", "high"],
              priority: 120,
            },
          ],
        },
      ],
      routes: [],
    };
    expect(() => validateAggregatorConfig(config)).not.toThrow();

    const outOfRange = {
      ...config,
      targets: [
        {
          ...base.targets[1]!,
          models: [{ endpoint: "ep-one", priority: 100_001 }],
        },
      ],
    };
    expect(() => validateAggregatorConfig(outOfRange)).toThrow(/priority/);
  });

  it("rejects duplicate model endpoints on one target", () => {
    const config = {
      ...base,
      targets: [
        {
          ...base.targets[1]!,
          models: [{ endpoint: "ep-one" }, { endpoint: "ep-one", displayName: "duplicate" }],
        },
      ],
      routes: [],
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/模型接入点重复/);
  });

  it("calls duplicate Ferry entries model IDs instead of Ark endpoints", () => {
    const config = {
      ...base,
      targets: [
        {
          ...base.targets[0]!,
          models: ["ferry-gpt-6-2-astra-ap", "ferry-gpt-6-2-astra-ap"],
        },
      ],
      routes: [],
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/模型 ID 重复/);
  });

  it("accepts custom third-party sources with model list URLs and maps standard wire paths", () => {
    const customTarget = {
      id: "custom",
      name: "Custom",
      sourceType: "custom" as const,
      baseUrl: "https://thirdparty.example/v1",
      wireApi: "chat_completions" as const,
      auth: { type: "none" as const },
      modelsUrl: "https://thirdparty.example/v1/models",
      models: ["gpt-5"],
      modelMapping: { prefix: "custom-" },
      match: { enabled: true, match: "prefix" as const, pattern: "custom-", priority: 80 },
    };
    const config = { ...base, routes: [], targets: [customTarget] };
    expect(() => validateAggregatorConfig(config)).not.toThrow();
    const route = explainRoute(config, "custom-gpt-5");
    expect(route.matched).toBe(true);
    expect(route.targetId).toBe("custom");
    expect(route.upstreamModel).toBe("gpt-5");
    expect(route.finalUrl).toBe("https://thirdparty.example/v1/chat/completions");

    const duplicate = {
      ...config,
      targets: [{ ...customTarget, models: ["gpt-5", "gpt-5"] }],
    };
    expect(() => validateAggregatorConfig(duplicate)).toThrow(/模型 ID 重复/);
  });

  it("rejects duplicate target prefixes and cross-target exposed model conflicts", () => {
    const shared = { ...base.targets[0]!, models: ["shared-model"] };
    const duplicatePrefix = {
      ...base,
      routes: [],
      targets: [
        { ...shared, id: "a", modelMapping: { prefix: "team/" } },
        {
          ...shared,
          id: "b",
          baseUrl: "http://127.0.0.1:8792/v1",
          modelMapping: { prefix: "team/" },
        },
      ],
    };
    expect(() => validateAggregatorConfig(duplicatePrefix)).toThrow(/相同的模型前缀/);

    const duplicateModel = {
      ...base,
      routes: [],
      targets: [
        { ...shared, id: "a", modelMapping: { prefix: "team/" } },
        {
          ...shared,
          id: "b",
          baseUrl: "http://127.0.0.1:8792/v1",
          models: ["team/shared-model"],
        },
      ],
    };
    expect(() => validateAggregatorConfig(duplicateModel)).toThrow(/对外模型名/);

    const distinctPrefixes = {
      ...base,
      routes: [],
      targets: [
        { ...shared, id: "a", modelMapping: { prefix: "a/" } },
        { ...shared, id: "b", baseUrl: "http://127.0.0.1:8792/v1", modelMapping: { prefix: "b/" } },
      ],
    };
    expect(() => validateAggregatorConfig(distinctPrefixes)).not.toThrow();
  });
});

describe("validateAggregatorConfig quota", () => {
  const quota = {
    enabled: true,
    maxWaitMs: 60_000,
    safetyRatio: 0.85,
    outputReserveTokens: 4096,
    groups: [{ id: "g1", name: "Ark 额度", tpm: 100_000 }],
  };
  const withQuota = () => ({
    ...base,
    routes: [{ ...legacyRoute, quotaGroupId: "g1" }],
    quota,
  });

  it("accepts a route bound to an existing quota group", () => {
    expect(() => validateAggregatorConfig(withQuota())).not.toThrow();
  });

  it("fills quota defaults when omitted", () => {
    const config = validateAggregatorConfig({
      ...base,
      quota: { enabled: true, groups: quota.groups },
    });
    expect(config.quota?.maxWaitMs).toBe(86_400_000);
    expect(config.quota?.safetyRatio).toBe(0.85);
    expect(config.quota?.outputReserveTokens).toBe(4096);
  });

  it("rejects duplicate quota group ids", () => {
    const config = {
      ...withQuota(),
      quota: { ...quota, groups: [...quota.groups, { ...quota.groups[0] }] },
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/额度组 ID 重复/);
  });

  it("rejects a route referencing a missing quota group or quota config", () => {
    const missingGroup = {
      ...withQuota(),
      routes: [{ ...legacyRoute, targetId: "ferry", quotaGroupId: "missing" }],
    };
    expect(() => validateAggregatorConfig(missingGroup)).toThrow(/额度组不存在/);
    const withoutQuota = {
      ...base,
      routes: [{ ...legacyRoute, quotaGroupId: "g1" }],
    };
    expect(() => validateAggregatorConfig(withoutQuota)).toThrow(/尚未配置额度/);
  });

  it("requires a shared secret and rejects ambiguous coordinator modes", () => {
    const urlOnly = withQuota();
    (urlOnly.quota as Record<string, unknown>).coordinatorUrl = "http://10.0.0.2:8792";
    expect(() => validateAggregatorConfig(urlOnly)).toThrow(/共享密钥引用/);

    const both = withQuota();
    Object.assign(both.quota as Record<string, unknown>, {
      coordinatorUrl: "http://10.0.0.2:8792",
      coordinatorSecretRef: "quota-secret",
      coordinatorServePort: 8792,
    });
    expect(() => validateAggregatorConfig(both)).toThrow(/不能同时配置/);

    const samePort = withQuota();
    Object.assign(samePort.quota as Record<string, unknown>, {
      coordinatorSecretRef: "quota-secret",
      coordinatorServePort: base.port,
    });
    expect(() => validateAggregatorConfig(samePort)).toThrow(/不能与聚合代理监听端口相同/);

    const badUrl = withQuota();
    Object.assign(badUrl.quota as Record<string, unknown>, {
      coordinatorSecretRef: "quota-secret",
      coordinatorUrl: "ftp://10.0.0.2:8792",
    });
    expect(() => validateAggregatorConfig(badUrl)).toThrow(/http\/https/);
  });

  it("accepts per-model dynamic concurrency tiers and fills their defaults", () => {
    const baseConfig = withQuota();
    const targets = baseConfig.targets.map((target) =>
      target.id === "ferry"
        ? Object.assign({}, target, {
            models: [
              {
                endpoint: "ferry-dyn",
                dynamicConcurrency: {
                  enabled: true,
                  tiers: [
                    { usageRatePercent: 10, concurrency: 5 },
                    { usageRatePercent: 30, concurrency: 2 },
                    { usageRatePercent: 100, concurrency: 1 },
                  ],
                },
              },
            ],
          })
        : target,
    );
    const configWithQuota = {
      ...baseConfig,
      targets,
      quota: {
        enabled: true,
        maxWaitMs: 60_000,
        safetyRatio: 0.85,
        outputReserveTokens: 4096,
        groups: [{ id: "g1", name: "Ark 额度", tpm: 100_000 }],
        concurrencyEnabled: true,
      },
    };
    const validated = validateAggregatorConfig(configWithQuota);
    const ferry = validated.targets.find((target) => target.id === "ferry")!;
    const model = ferry.models?.[0];
    expect(typeof model === "object" ? model.dynamicConcurrency : undefined).toMatchObject({
      enabled: true,
      updateIntervalMs: 3_600_000,
      windowMs: 3_600_000,
      percentile: 90,
      tiers: [
        { usageRatePercent: 10, concurrency: 5 },
        { usageRatePercent: 30, concurrency: 2 },
        { usageRatePercent: 100, concurrency: 1 },
      ],
    });
  });

  it("rejects invalid per-model dynamic concurrency settings", () => {
    const cleanQuota = () => ({
      enabled: true,
      maxWaitMs: 60_000,
      safetyRatio: 0.85,
      outputReserveTokens: 4096,
      groups: [{ id: "g1", name: "Ark 额度", tpm: 100_000 }],
    });
    const dynamic = (
      overrides: Record<string, unknown> = {},
      { concurrencyEnabled = true }: { concurrencyEnabled?: boolean } = {},
    ) => {
      const baseConfig = withQuota();
      const targets = baseConfig.targets.map((target) =>
        target.id === "ferry"
          ? Object.assign({}, target, {
              models: [
                {
                  endpoint: "ferry-dyn",
                  dynamicConcurrency: {
                    enabled: true,
                    tiers: [{ usageRatePercent: 10, concurrency: 5 }],
                    ...overrides,
                  },
                },
              ],
            })
          : target,
      );
      return {
        ...baseConfig,
        targets,
        quota: {
          ...cleanQuota(),
          ...(concurrencyEnabled ? { concurrencyEnabled: true } : {}),
        },
      };
    };
    expect(() => validateAggregatorConfig(dynamic({}, { concurrencyEnabled: false }))).toThrow(
      /需先启用任务并发度/,
    );
    expect(() =>
      validateAggregatorConfig(
        dynamic({
          tiers: [
            { usageRatePercent: 20, concurrency: 5 },
            { usageRatePercent: 10, concurrency: 3 },
          ],
        }),
      ),
    ).toThrow(/严格递增/);
    expect(() =>
      validateAggregatorConfig(
        dynamic({
          tiers: [
            { usageRatePercent: 10, concurrency: 2 },
            { usageRatePercent: 30, concurrency: 4 },
          ],
        }),
      ),
    ).toThrow(/并发令牌不增/);
  });

  it("ignores legacy global dynamic concurrency in favor of per-model config", () => {
    const config = validateAggregatorConfig({
      ...withQuota(),
      quota: {
        enabled: true,
        maxWaitMs: 60_000,
        safetyRatio: 0.85,
        outputReserveTokens: 4096,
        groups: [{ id: "g1", name: "Ark 额度", tpm: 100_000 }],
        concurrencyEnabled: true,
        dynamicConcurrency: { enabled: true, tiers: [{ usageRatePercent: 10, concurrency: 5 }] },
      },
    });
    expect(config.quota?.concurrencyEnabled).toBe(true);
  });
});

describe("matching", () => {
  it("matches exact, prefix and wildcard", () => {
    expect(routeMatchesModel({ ...legacyRoute, match: "exact", pattern: "m1" }, "m1")).toBe(true);
    expect(
      routeMatchesModel({ ...legacyRoute, match: "prefix", pattern: "ferry-" }, "ferry-x"),
    ).toBe(true);
    expect(
      routeMatchesModel(
        { ...legacyRoute, match: "wildcard", pattern: "ark/*-flash" },
        "ark/a-flash",
      ),
    ).toBe(true);
  });

  it("does not match disabled rules", () => {
    expect(routeMatchesModel({ ...legacyRoute, enabled: false }, "ferry-x")).toBe(false);
  });

  it("escapes regex metacharacters in wildcard patterns", () => {
    const re = wildcardToRegExp("a.b*");
    expect(re.test("a.b")).toBe(true);
    expect(re.test("a.bXYZ")).toBe(true);
    expect(re.test("axb")).toBe(false);
    expect(re.test("aXb")).toBe(false);
  });

  it("orders by priority desc with stable tie order", () => {
    const routes = [
      { ...legacyRoute, id: "low", priority: 1 },
      { ...legacyRoute, id: "high", priority: 100 },
      { ...legacyRoute, id: "tie-a", priority: 50 },
      { ...legacyRoute, id: "tie-b", priority: 50 },
    ];
    expect(orderedRoutes(routes).map((r) => r.id)).toEqual(["high", "tie-a", "tie-b", "low"]);
  });
});

describe("resolveRoute", () => {
  it("derives implicit routes from target match conditions", () => {
    const routes = effectiveRoutes(base);
    expect(routes.map((route) => route.targetId)).toEqual(["ferry", "ark"]);
    expect(routes.every((route) => route.pattern === `${route.targetId}-`)).toBe(true);
  });

  it("routes ferry prefix without rewrite", () => {
    const resolved = resolveRoute(base, "ferry-deepseek");
    expect(resolved?.target.id).toBe("ferry");
    expect(resolved?.upstreamModel).toBe("ferry-deepseek");
    expect(resolved?.modelChanged).toBe(false);
  });

  it("routes ark prefix and strips it for the upstream endpoint", () => {
    const resolved = resolveRoute(base, "ark-ep-20261214193227-fjkqw");
    expect(resolved?.target.id).toBe("ark");
    expect(resolved?.upstreamModel).toBe("ep-20261214193227-fjkqw");
    expect(resolved?.modelChanged).toBe(true);
  });

  it("supports explicit renames and model overrides on legacy routes", () => {
    const config = {
      ...base,
      targets: [
        {
          ...base.targets[1]!,
          modelMapping: { prefix: "ark-", renames: { "ep-real": "deepseek" } },
        },
      ],
      routes: [
        {
          ...legacyRoute,
          id: "legacy-alias",
          targetId: "ark",
          pattern: "team/",
          modelOverride: "ep-x",
        },
      ],
    };
    expect(resolveRoute(config, "ark-deepseek")?.upstreamModel).toBe("ep-real");
    expect(resolveRoute(config, "team/anything")?.upstreamModel).toBe("ep-x");
  });

  it("returns undefined for unknown models", () => {
    expect(resolveRoute(base, "something-else")).toBeUndefined();
  });

  it("falls back to default target when model absent", () => {
    const config = { ...base, defaultTargetId: "ark" };
    const resolved = resolveRoute(config, undefined);
    expect(resolved?.target.id).toBe("ark");
  });

  it("first matching rule wins by priority across target matches and legacy routes", () => {
    const config = {
      ...base,
      targets: [
        {
          ...base.targets[0]!,
          match: { enabled: true, match: "prefix" as const, pattern: "m-", priority: 10 },
        },
        {
          ...base.targets[1]!,
          match: { enabled: true, match: "exact" as const, pattern: "m-x", priority: 999 },
        },
      ],
      routes: [],
    };
    expect(resolveRoute(config, "m-x")?.route.id).toBe("target_match_ark");
  });
});

describe("buildUpstreamUrl", () => {
  it("maps /v1/responses to ferry base path", () => {
    expect(buildUpstreamUrl("http://127.0.0.1:8790/v1", "/v1/responses")).toBe(
      "http://127.0.0.1:8790/v1/responses",
    );
  });

  it("maps /v1/responses onto ark /api/v3 base without doubling /v1", () => {
    expect(buildUpstreamUrl("https://ark.example/api/v3", "/v1/responses")).toBe(
      "https://ark.example/api/v3/responses",
    );
  });

  it("preserves query strings", () => {
    expect(buildUpstreamUrl("http://h/v1", "/v1/responses", "?stream=true")).toBe(
      "http://h/v1/responses?stream=true",
    );
  });

  it("maps bare /v1 to base root", () => {
    expect(buildUpstreamUrl("http://h/api/v3", "/v1")).toBe("http://h/api/v3/");
  });
});

describe("disabled targets", () => {
  it("skips a disabled source for model matching and default fallback", () => {
    const disabled = {
      ...base,
      defaultTargetId: "ferry",
      targets: base.targets.map((target) =>
        target.id === "ferry" ? { ...target, match: { ...target.match!, enabled: false } } : target,
      ),
    };
    expect(resolveRoute(disabled, "ferry-gpt-5")).toBeUndefined();
    expect(resolveRoute(disabled, undefined)).toBeUndefined();
    expect(resolveRoute(disabled, "ark-ep-20261214193227-fjkqw")?.target.id).toBe("ark");
  });
});

describe("explainRoute", () => {
  it("defaults a target without wireApi/wireApis to the Responses URL", () => {
    const legacy = {
      ...base,
      targets: base.targets.map((target) => {
        const { wireApi: _wireApi, wireApis: _wireApis, ...rest } = target;
        return rest;
      }),
    };
    const result = explainRoute(legacy, "ark-ep-20261214193227-fjkqw");
    expect(result.matched).toBe(true);
    expect(result.targetId).toBe("ark");
    expect(result.upstreamModel).toBe("ep-20261214193227-fjkqw");
    expect(result.finalUrl).toBe("https://ark-cn-beijing.bytedance.net/api/v3/responses");
    expect(result.finalUrls).toBeUndefined();
  });

  it("returns one final URL for each supported wire API", () => {
    const result = explainRoute(base, "ark-ep-20261214193227-fjkqw");
    expect(result.matched).toBe(true);
    expect(result.finalUrl).toBeUndefined();
    expect(result.finalUrls).toEqual([
      {
        protocol: "responses",
        url: "https://ark-cn-beijing.bytedance.net/api/v3/responses",
      },
      {
        protocol: "chat_completions",
        url: "https://ark-cn-beijing.bytedance.net/api/v3/chat/completions",
      },
      {
        protocol: "messages",
        url: "https://ark-cn-beijing.bytedance.net/api/compatible/v1/messages",
      },
    ]);
  });

  it("reports one final URL when the target supports a single wire API", () => {
    const pinned = {
      ...base,
      targets: base.targets.map((target) =>
        target.id === "ferry"
          ? { ...target, wireApi: "messages" as const, wireApis: ["messages" as const] }
          : target,
      ),
    };
    const result = explainRoute(pinned, "ferry-gpt-5");
    expect(result.finalUrl).toBe("http://127.0.0.1:8790/v1/messages");
    expect(result.finalUrls).toBeUndefined();
  });

  it("explains an unmatched model", () => {
    const result = explainRoute(base, "nope");
    expect(result.matched).toBe(false);
    expect(result.error).toContain("没有匹配");
  });
});
