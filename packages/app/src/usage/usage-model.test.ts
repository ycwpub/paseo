import { expect, test } from "vitest";
import { initialUsageForm, observedValue, parseBudgetForm, parseUsageForm } from "./usage-model";

test.each(["", "0", "-1", "Infinity", "NaN"])("rejects invalid budget %s", (amount) => {
  expect(() => parseBudgetForm(amount, "80,100")).toThrow("预算参数无效");
});
test.each([
  "80,80",
  "0",
  "-1",
  "Infinity",
  "1,",
  Array.from({ length: 17 }, (_, i) => i + 1).join(","),
])("rejects invalid thresholds %s", (thresholds) => {
  expect(() => parseBudgetForm("10", thresholds)).toThrow("预算参数无效");
});
test("permits a positive finite budget with no thresholds, without inventing defaults", () => {
  expect(parseBudgetForm("0.01", "")).toEqual({ amountUsd: 0.01, thresholds: [] });
});
test.each([
  { from: "2026-02-30T00:00:00Z" },
  { to: "2026-12-02T00:00:00+00:00" },
  { groupBy: "model,model" },
  { rankBy: "price" },
  { rankLimit: "" },
])("rejects noncanonical query inputs %j", (changes) => {
  expect(() => parseUsageForm({ ...initialUsageForm(), ...changes })).toThrow("查询参数无效");
});
test("observed zero is distinct from an unobserved amount", () => {
  expect(observedValue(0, 1)).toBe("0");
  expect(observedValue(0, 0)).toBe("未知");
});
