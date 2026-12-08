import { expect, it } from "vitest";
import { UsageTotalsSchema } from "@getpaseo/protocol/usage/usage-messages";
import { UsageAccumulator } from "./usage-report-totals.js";

it("uses exact shortest-decimal accumulation at subnormal and overflowing numeric projection boundaries", () => {
  for (const [values, expected] of [
    [[0.1, 0.2], 0.3],
    [[Number.MIN_VALUE, Number.MIN_VALUE], 1e-323],
    [[Number.MAX_VALUE, Number.MAX_VALUE], Number.MAX_VALUE],
  ] as const) {
    const accumulator = new UsageAccumulator();
    values.forEach((value, index) =>
      accumulator.add({
        invocationId: String(index),
        agentId: "a",
        provider: "p",
        startedAt: 0,
        status: "completed",
        usage: { totalCostUsd: value, inputTokens: value },
      }),
    );
    const totals = UsageTotalsSchema.parse(accumulator.finish());
    expect(totals.totalCostUsd).toBe(expected);
    expect(totals.inputTokens).toBe(expected);
    expect(JSON.stringify(totals)).not.toMatch(/coefficient|exponent/);
  }
});
