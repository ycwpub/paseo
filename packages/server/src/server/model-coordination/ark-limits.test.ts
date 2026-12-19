import { describe, expect, it } from "vitest";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";
import { collectArkModelLimits, resolveArkModelLimit } from "./ark-limits.js";

const connections: Record<string, ArkConnection> = {
  "ark-main": {
    id: "ark-main",
    endpoint: "ep-flash",
    api_key: "ARK_KEY",
    base_url: "https://ark.example/api",
    wire_api: "responses",
    agents: ["codex", "claude"],
    addTerminal: false,
    defaultModelId: "flash",
    models: {
      flash: {
        endpoint: "ep-flash",
        name: "Flash",
        tokensPerMinute: 120_000,
        maxConcurrency: 2,
        agents: ["codex"],
      },
      pro: {
        endpoint: "ep-pro",
        name: "Pro",
        agents: ["claude"],
      },
    },
  },
};

describe("Ark model limit resolution", () => {
  it("collects TPM limits with local id, endpoint and aggregator aliases", () => {
    const limits = collectArkModelLimits(connections);
    expect(limits).toEqual([
      {
        key: "model:ark-main:ep-flash",
        models: ["ep-flash", "flash", "ark-main/ep-flash", "ark-main/flash"],
        tokensPerMinute: 120_000,
      },
    ]);
  });

  it("resolves provider/model for every agent conversation", () => {
    expect(
      resolveArkModelLimit(connections, { provider: "ark-main-codex", model: "flash" }),
    ).toMatchObject({
      connectionId: "ark-main",
      modelId: "flash",
      endpoint: "ep-flash",
      key: "model:ark-main:ep-flash",
      tokensPerMinute: 120_000,
      maxConcurrency: 2,
    });
    expect(
      resolveArkModelLimit(connections, { provider: "ark-main-codex", model: "ep-flash" }),
    ).toMatchObject({ maxConcurrency: 2 });
    expect(
      resolveArkModelLimit(connections, { provider: "ark-main-codex", model: null }),
    ).toMatchObject({ maxConcurrency: 2 });
    expect(
      resolveArkModelLimit(connections, { provider: "ark-main-claude", model: "pro" }),
    ).toBeNull();
    expect(
      resolveArkModelLimit(connections, { provider: "other-codex", model: "flash" }),
    ).toBeNull();
  });

  it("returns no limits when there are no configured connections or fields", () => {
    expect(collectArkModelLimits(undefined)).toEqual([]);
    const plain: Record<string, ArkConnection> = {
      "ark-plain": {
        ...connections["ark-main"]!,
        id: "ark-plain",
        endpoint: "ep-plain",
        defaultModelId: "flash",
        models: { flash: { endpoint: "ep-plain", agents: ["codex"] } },
      },
    };
    expect(resolveArkModelLimit(plain, { provider: "ark-plain-codex", model: "flash" })).toBeNull();
  });
});
