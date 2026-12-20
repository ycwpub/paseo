import { describe, expect, test } from "vitest";
import { buildCodexModelCatalog } from "./model-catalog.js";

describe("buildCodexModelCatalog", () => {
  test("assigns ascending priorities so Codex lists models in source order", () => {
    const catalog = buildCodexModelCatalog([
      { id: "ledger-model", label: "Ledger" },
      { id: "ferry-a", label: "Ferry A" },
      { id: "ferry-b", label: "Ferry B" },
    ]);

    expect(catalog.models.map((model) => model.slug)).toEqual([
      "ledger-model",
      "ferry-a",
      "ferry-b",
    ]);
    expect(catalog.models.map((model) => model.priority)).toEqual([0, 1, 2]);
  });
});
