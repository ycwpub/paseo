import { describe, expect, test } from "vitest";
import { ProviderOverridesSchema } from "./provider-config.js";
import { MutableDaemonConfigPatchSchema, ServerInfoStatusPayloadSchema } from "./messages.js";

describe("model sources protocol", () => {
  test("accepts model sources and aliases in persisted config and patches", () => {
    const overrides = {
      codex: {
        modelSources: [
          {
            id: "ferry",
            url: "http://127.0.0.1:8790/_ferry/models",
            format: "ferry",
            refreshIntervalMinutes: 1440,
            headers: { "x-ferry-token": "${FERRY_TOKEN}" },
            labelPrefix: "Ferry ",
          },
        ],
        modelAliases: { "ferry-old": "ferry-new" },
      },
    };
    expect(ProviderOverridesSchema.parse(overrides)).toEqual(overrides);
    expect(MutableDaemonConfigPatchSchema.parse({ providers: overrides })).toEqual({
      providers: overrides,
    });
  });

  test("rejects non-http URLs, duplicate IDs and too-frequent refresh", () => {
    const base = { id: "ferry", url: "http://127.0.0.1:8790/_ferry/models", format: "ferry" };
    expect(
      ProviderOverridesSchema.safeParse({
        codex: { modelSources: [{ ...base, url: "file:///x" }] },
      }).success,
    ).toBe(false);
    expect(
      ProviderOverridesSchema.safeParse({
        codex: {
          modelSources: [base, { ...base, url: "https://example.com/models" }],
        },
      }).success,
    ).toBe(false);
    expect(
      ProviderOverridesSchema.safeParse({
        codex: { modelSources: [{ ...base, refreshIntervalMinutes: 4 }] },
      }).success,
    ).toBe(false);
  });

  test("keeps older configs valid and advertises the optional feature", () => {
    expect(ProviderOverridesSchema.parse({ codex: { modelLabels: { a: "A" } } })).toEqual({
      codex: { modelLabels: { a: "A" } },
    });
    expect(
      ServerInfoStatusPayloadSchema.parse({
        status: "server_info",
        serverId: "host",
        features: { modelSources: true },
      }).features?.modelSources,
    ).toBe(true);
  });
});
