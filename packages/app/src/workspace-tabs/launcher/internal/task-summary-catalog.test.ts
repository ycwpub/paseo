import { describe, expect, it } from "vitest";
import { getBuiltInLaunchOrder as getBaseBuiltInLaunchOrder } from "./catalog";
import { getBuiltInLaunchOrder } from "./task-summary-catalog";

describe("task summary launch order", () => {
  it.each(["primary", "supporting"] as const)(
    "keeps the main %s order and inserts task summary after files",
    (purpose) => {
      const order = getBuiltInLaunchOrder(purpose);
      expect(order.filter((item) => item !== "taskSummary")).toEqual(
        getBaseBuiltInLaunchOrder(purpose),
      );
      expect(order[order.indexOf("files") + 1]).toBe("taskSummary");
      expect(order.filter((item) => item === "taskSummary")).toHaveLength(1);
    },
  );
});
