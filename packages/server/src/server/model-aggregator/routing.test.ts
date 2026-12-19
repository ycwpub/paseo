import { describe, expect, it } from "vitest";
import {
  buildUpstreamUrl,
  defaultAggregatorConfig,
  explainRoute,
  orderedRoutes,
  resolveRoute,
  routeMatchesModel,
  validateAggregatorConfig,
  wildcardToRegExp,
} from "./routing.js";

const base = defaultAggregatorConfig();

describe("validateAggregatorConfig", () => {
  it("accepts the default config", () => {
    expect(() => validateAggregatorConfig(base)).not.toThrow();
  });

  it("rejects non-loopback host", () => {
    expect(() => validateAggregatorConfig({ ...base, host: "0.0.0.0" })).toThrow(/回环/);
  });

  it("rejects duplicate target ids", () => {
    const config = { ...base, targets: [base.targets[0], base.targets[0]] };
    expect(() => validateAggregatorConfig(config)).toThrow(/目标 ID 重复/);
  });

  it("rejects routes pointing at missing targets", () => {
    const config = { ...base, routes: [{ ...base.routes[0], targetId: "nope" }] };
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

  it("rejects wildcard patterns without a star", () => {
    const config = {
      ...base,
      routes: [{ ...base.routes[0], match: "wildcard", pattern: "ferry" }],
    };
    expect(() => validateAggregatorConfig(config)).toThrow(/必须包含/);
  });

  it("rejects invalid http schemes", () => {
    const config = { ...base, targets: [{ ...base.targets[0], baseUrl: "ftp://127.0.0.1/x" }] };
    expect(() => validateAggregatorConfig(config)).toThrow(/http\/https/);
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
    routes: [{ ...base.routes[0], quotaGroupId: "g1" }],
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
      routes: [{ ...base.routes[0], quotaGroupId: "missing" }],
    };
    expect(() => validateAggregatorConfig(missingGroup)).toThrow(/额度组不存在/);
    const withoutQuota = {
      ...base,
      routes: [{ ...base.routes[0], quotaGroupId: "g1" }],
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
});

describe("matching", () => {
  it("matches exact, prefix and wildcard", () => {
    expect(
      routeMatchesModel({ ...base.routes[0], match: "exact", pattern: "m1", enabled: true }, "m1"),
    ).toBe(true);
    expect(
      routeMatchesModel(
        { ...base.routes[0], match: "prefix", pattern: "ferry-", enabled: true },
        "ferry-x",
      ),
    ).toBe(true);
    expect(
      routeMatchesModel(
        { ...base.routes[0], match: "wildcard", pattern: "ark/*-flash", enabled: true },
        "ark/a-flash",
      ),
    ).toBe(true);
  });

  it("does not match disabled rules", () => {
    expect(routeMatchesModel({ ...base.routes[0], enabled: false }, "ferry-x")).toBe(false);
  });

  it("escapes regex metacharacters in wildcard patterns", () => {
    const re = wildcardToRegExp("a.b*");
    expect(re.test("a.b")).toBe(true); // trailing * matches empty run
    expect(re.test("a.bXYZ")).toBe(true);
    expect(re.test("axb")).toBe(false); // '.' is a literal dot, not any-char
    expect(re.test("aXb")).toBe(false);
  });

  it("orders by priority desc with stable tie order", () => {
    const routes = [
      { ...base.routes[0], id: "low", priority: 1 },
      { ...base.routes[0], id: "high", priority: 100 },
      { ...base.routes[0], id: "tie-a", priority: 50 },
      { ...base.routes[0], id: "tie-b", priority: 50 },
    ];
    expect(orderedRoutes(routes).map((r) => r.id)).toEqual(["high", "tie-a", "tie-b", "low"]);
  });
});

describe("resolveRoute", () => {
  it("routes ferry prefix without rewrite", () => {
    const resolved = resolveRoute(base, "ferry-deepseek");
    expect(resolved?.target.id).toBe("ferry");
    expect(resolved?.upstreamModel).toBe("ferry-deepseek");
    expect(resolved?.modelChanged).toBe(false);
  });

  it("routes ep prefix to ark without rewrite", () => {
    const resolved = resolveRoute(base, "ep-20261214193227-fjkqw");
    expect(resolved?.target.id).toBe("ark");
  });

  it("rewrites ark alias to the real endpoint", () => {
    const resolved = resolveRoute(base, "ark/deepseek-v4-1-flash");
    expect(resolved?.target.id).toBe("ark");
    expect(resolved?.upstreamModel).toBe("ep-20261214193227-fjkqw");
    expect(resolved?.modelChanged).toBe(true);
  });

  it("returns undefined for unknown models", () => {
    expect(resolveRoute(base, "something-else")).toBeUndefined();
  });

  it("falls back to default target when model absent", () => {
    const config = { ...base, defaultTargetId: "ark" };
    const resolved = resolveRoute(config, undefined);
    expect(resolved?.target.id).toBe("ark");
  });

  it("first matching rule wins by priority", () => {
    const config = {
      ...base,
      routes: [
        { ...base.routes[0], id: "r-low", match: "prefix", pattern: "m-", priority: 10 },
        { ...base.routes[0], id: "r-high", match: "exact", pattern: "m-x", priority: 999 },
      ],
    };
    expect(resolveRoute(config, "m-x")?.route.id).toBe("r-high");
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

describe("explainRoute", () => {
  it("explains a matched route with final url and rewrite", () => {
    const result = explainRoute(base, "ark/deepseek-v4-1-flash");
    expect(result.matched).toBe(true);
    expect(result.targetId).toBe("ark");
    expect(result.upstreamModel).toBe("ep-20261214193227-fjkqw");
    expect(result.finalUrl).toBe("https://ark-cn-beijing.bytedance.net/api/v3/responses");
  });

  it("explains an unmatched model", () => {
    const result = explainRoute(base, "nope");
    expect(result.matched).toBe(false);
    expect(result.error).toContain("没有匹配");
  });
});
