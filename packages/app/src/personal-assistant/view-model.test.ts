import { expect, test } from "vitest";
import { evaluate, validateModel } from "./view-model";
test("UI15 evaluates pure expressions against a bounded model", () => {
  expect(evaluate({ $expr: ["fmt", "Water {0}", ["get", "water"]] }, { water: 250 })).toBe(
    "Water 250",
  );
  expect(
    evaluate(
      { $expr: ["map", ["get", "items"], ["get", "$item", "title"]] },
      { items: [{ title: "a" }] },
    ),
  ).toEqual(["a"]);
  expect(evaluate({ $expr: ["if", false, ["div", 1, 0], "safe"] }, {})).toBe("safe");
});
test("UI15 rejects prototype access, unbounded models and expression trees", () => {
  expect(() => evaluate({ $expr: ["get", "constructor"] }, {})).toThrow();
  expect(() => evaluate({ $expr: ["div", 1, 0] }, {})).toThrow();
  expect(() => validateModel({ items: Array(257).fill(1) })).toThrow();
  let node: unknown = 1;
  for (let i = 0; i < 10; i++) node = { $expr: ["add", node, 1] };
  expect(() => evaluate(node, {})).toThrow();
});
