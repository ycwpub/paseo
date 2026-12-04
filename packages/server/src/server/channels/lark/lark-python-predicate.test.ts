import { describe, expect, test } from "vitest";
import { evaluateLarkPythonPredicate } from "./lark-python-predicate.js";

describe("evaluateLarkPythonPredicate", () => {
  test("matches when the script assigns a true boolean result", () => {
    expect(evaluateLarkPythonPredicate('result = "结算" in value', "结算问题")).toBe(true);
  });

  test("does not match when the script assigns a false boolean result", () => {
    expect(evaluateLarkPythonPredicate('result = "结算" in value', "研发问题")).toBe(false);
  });

  test("treats a non-boolean result as a non-match", () => {
    expect(evaluateLarkPythonPredicate("result = 123", "anything")).toBe(false);
  });

  test("treats a script that raises as a non-match", () => {
    expect(evaluateLarkPythonPredicate('raise RuntimeError("boom")', "anything")).toBe(false);
  });
});
