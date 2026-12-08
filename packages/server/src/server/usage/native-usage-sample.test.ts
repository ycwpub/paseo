import { describe, expect, it } from "vitest";
import { NativeUsageSampleSchema } from "./native-usage-sample.js";

describe("native accounting sample evidence", () => {
  const observation = {
    source: "query.modelUsage",
    field: "inputTokens",
    value: 3,
    sequence: 1,
    basis: "session-cumulative",
    scopeId: "session",
    generation: { id: "g1", ordinal: 1 },
    coverage: "main-loop",
    model: "actual-model",
    baseline: { value: 1, sequence: 0 },
  };
  it("requires explicit field basis, scope and generation instead of inferring from provider", () => {
    expect(
      NativeUsageSampleSchema.safeParse({ turnId: "turn", observations: [observation] }).success,
    ).toBe(true);
    for (const field of ["source", "basis", "scopeId", "generation", "sequence", "coverage"]) {
      const invalid: Record<string, unknown> = { ...observation };
      delete invalid[field];
      expect(
        NativeUsageSampleSchema.safeParse({ turnId: "turn", observations: [invalid] }).success,
      ).toBe(false);
    }
  });
  it("bounds every sample and rejects nonfinite values and unproven baseline order", () => {
    for (const observations of [
      Array.from({ length: 65 }, () => observation),
      [{ ...observation, value: NaN }],
      [{ ...observation, baseline: { value: 1, sequence: 2 } }],
    ])
      expect(NativeUsageSampleSchema.safeParse({ turnId: "turn", observations }).success).toBe(
        false,
      );
  });
});
