import { describe, expect, test } from "vitest";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import { buildPruneStaleModelsPatch, staleConfiguredModelIds } from "./stale-models.js";

function override(): ProviderOverride {
  return {
    models: [
      { id: "current", label: "Current" },
      { id: "stale", label: "Stale" },
      { id: "alias-target", label: "Alias target" },
    ],
    additionalModels: [{ id: "custom", label: "Custom" }],
    modelLabels: { current: "Renamed current", stale: "Renamed stale", custom: "Custom label" },
    shownModels: ["current", "stale"],
    excludedModels: ["stale"],
    modelAliases: { "old-id": "alias-target" },
  };
}

describe("stale configured model pruning", () => {
  test("lists configured models missing from sources but keeps alias targets", () => {
    const sourceIds = new Set(["current"]);
    expect(staleConfiguredModelIds(override(), sourceIds)).toEqual(["stale"]);
  });

  test("builds a patch that removes stale models and their labels without touching other config", () => {
    const result = buildPruneStaleModelsPatch(override(), new Set(["current"]));
    expect(result?.removed).toEqual(["stale"]);
    expect(result?.patch).toEqual({
      models: [
        { id: "current", label: "Current" },
        { id: "alias-target", label: "Alias target" },
      ],
      modelLabels: { current: "Renamed current", custom: "Custom label" },
      shownModels: ["current"],
    });
  });

  test("returns null when every configured model still exists in a source", () => {
    const result = buildPruneStaleModelsPatch(
      override(),
      new Set(["current", "stale", "alias-target"]),
    );
    expect(result).toBeNull();
  });

  test("returns null when only alias targets are missing from sources", () => {
    const result = buildPruneStaleModelsPatch(override(), new Set(["current", "stale"]));
    expect(result).toBeNull();
  });
});
