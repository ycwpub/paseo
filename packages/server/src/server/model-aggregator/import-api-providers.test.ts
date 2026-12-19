import { describe, expect, it } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { defaultAggregatorConfig } from "./routing.js";
import { importApiProvidersIntoAggregator } from "./import-api-providers.js";

function connection(): ArkConnection {
  return {
    id: "ark-test",
    providerType: "ark",
    endpoint: "ep-one",
    api_key: "LIFE_SETTLE_ONCALL_ARK_API_KEY",
    base_url: "https://ark.cn-beijing.bytedance.net/api/v3",
    wire_api: "responses",
    agents: [],
    addTerminal: false,
    name: "方舟测试",
    providerName: "团队方舟",
    models: {
      "ep-one": {
        endpoint: "ep-one",
        name: "主模型",
        agents: [],
      },
      "ep-two": {
        endpoint: "ep-two",
        name: "备用模型",
        agents: [],
      },
    },
  };
}

describe("importApiProvidersIntoAggregator", () => {
  it("imports connections as ark targets with shared base URL, manual models and an ark prefix match", () => {
    const first = importApiProvidersIntoAggregator(defaultAggregatorConfig(), {
      "ark-test": connection(),
    });
    expect(first.summary).toEqual({ targetCount: 1, routeCount: 1, modelCount: 2 });
    const target = first.config.targets.find((item) => item.id === "api-ark-test");
    expect(target).toMatchObject({
      name: "团队方舟",
      sourceType: "ark",
      baseUrl: "https://ark.cn-beijing.bytedance.net/api",
      wireApi: "responses",
      auth: { type: "bearer", envKey: "LIFE_SETTLE_ONCALL_ARK_API_KEY" },
      modelMapping: { prefix: "ark-" },
      match: {
        enabled: true,
        match: "prefix",
        pattern: "ark-",
        priority: 110,
      },
    });
    expect(target?.models).toEqual([
      { endpoint: "ep-one", displayName: "主模型" },
      { endpoint: "ep-two", displayName: "备用模型" },
    ]);
    expect(first.config.routes.filter((route) => route.targetId === "api-ark-test")).toHaveLength(
      0,
    );
  });

  it("is idempotent and preserves unrelated user targets and routes", () => {
    const existing = defaultAggregatorConfig();
    existing.targets.push({
      id: "custom",
      name: "Custom",
      baseUrl: "https://example.com/v1",
      auth: { type: "none" },
    });
    existing.routes.push({
      id: "custom-route",
      name: "Custom",
      enabled: true,
      match: "prefix",
      pattern: "custom-",
      priority: 50,
      targetId: "custom",
    });
    const first = importApiProvidersIntoAggregator(existing, { "ark-test": connection() });
    const second = importApiProvidersIntoAggregator(first.config, { "ark-test": connection() });
    expect(second.config.targets.filter((item) => item.id === "api-ark-test")).toHaveLength(1);
    expect(second.config.routes.filter((route) => route.targetId === "api-ark-test")).toHaveLength(
      0,
    );
    expect(second.config.targets.find((item) => item.id === "api-ark-test")?.match?.pattern).toBe(
      "ark-",
    );
    expect(second.config.targets.some((item) => item.id === "custom")).toBe(true);
    expect(second.config.routes.some((route) => route.id === "custom-route")).toBe(true);
  });
});
