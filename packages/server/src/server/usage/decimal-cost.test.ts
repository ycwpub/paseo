import { describe, expect, it } from "vitest";
import { costUnits, exactCost, projectCost, ExactCostSchema } from "./decimal-cost.js";

describe("exact shortest decimal costs", () => {
  it("subtracts and sums without a binary intermediate", () => {
    expect(projectCost(exactCost(costUnits(0.3) - costUnits(0.2)))).toBe(0.1);
    expect(projectCost(exactCost(costUnits(0.3) - costUnits(0.2) + costUnits(0.2)))).toBe(0.3);
  });
  it("supports subnormal and overflowing numeric projections with bounded serializable evidence", () => {
    expect(projectCost(exactCost(costUnits(Number.MIN_VALUE)))).toBe(Number.MIN_VALUE);
    expect(projectCost(exactCost(costUnits(Number.MAX_VALUE) * 2n))).toBe(Number.MAX_VALUE);
    expect(
      ExactCostSchema.safeParse({ coefficient: "1".repeat(1025), exponent: -324 }).success,
    ).toBe(false);
    expect(() => costUnits(-1)).toThrow();
    expect(() => costUnits(Infinity)).toThrow();
  });
});
