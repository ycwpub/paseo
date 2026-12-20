import { describe, expect, it } from "vitest";
import { shouldRefreshAggregatorModels } from "./model-aggregator-catalog";

describe("shouldRefreshAggregatorModels", () => {
  it("refreshes only when enabled, healthy and the target signature changed", () => {
    expect(shouldRefreshAggregatorModels(true, true, "new", null)).toBe(true);
    expect(shouldRefreshAggregatorModels(true, true, "new", "old")).toBe(true);
    expect(shouldRefreshAggregatorModels(true, true, "same", "same")).toBe(false);
    expect(shouldRefreshAggregatorModels(true, false, "new", null)).toBe(false);
    expect(shouldRefreshAggregatorModels(false, true, "new", null)).toBe(false);
    expect(shouldRefreshAggregatorModels(true, true, null, null)).toBe(false);
  });
});
