import { describe, expect, test } from "vitest";
import { resolveModelAlias } from "./aliases.js";

describe("model alias resolution", () => {
  test("maps one hop to a known target", () => {
    const aliases = { old: "new", new: "newer" };
    expect(resolveModelAlias("old", aliases, new Set(["new", "newer"]))).toBe("new");
  });

  test("returns the original ID when the alias target is missing", () => {
    expect(resolveModelAlias("old", { old: "missing" }, new Set(["old"]))).toBe("old");
  });

  test("leaves unaliased models untouched", () => {
    expect(resolveModelAlias("native", { old: "new" }, new Set(["native"]))).toBe("native");
  });
});
