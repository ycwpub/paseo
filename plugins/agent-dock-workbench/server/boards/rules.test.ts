import { expect, test } from "vitest";
import { boardLive, columnSpec } from "../../shared/boards.js";
import { matchesRule } from "./rules.js";

test("planned tasks match plan rules, but closed tasks never revert to plan", () => {
  const live = boardLive.parse({
    entityKind: "task",
    entityId: "planned",
    title: "Plan",
    taskState: "needs_user",
    plan: true,
    updatedAt: new Date().toISOString(),
  });
  const rule = columnSpec.parse({ name: "Plans", rule: { taskStates: ["plan"] } }).rule!;
  expect(matchesRule(rule, live)).toBe(true);
  expect(matchesRule(rule, { ...live, taskState: "closed" })).toBe(false);
});
