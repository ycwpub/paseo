import { expect, test } from "vitest";
import { localDateRange, parseScopeDateRange, scopeRoute } from "./usage-scope-model";

test("calendar ranges use local midnight across month and DST boundaries", () => {
  const now = new Date(2026, 2, 9, 12);
  const today = localDateRange("today", now);
  expect(today.from).toBe(new Date(2026, 2, 9).getTime());
  expect(today.to).toBe(new Date(2026, 2, 10).getTime());
  expect(localDateRange("7d", now).from).toBe(new Date(2026, 2, 3).getTime());
  expect(localDateRange("month", now).from).toBe(new Date(2026, 2, 1).getTime());
  expect(parseScopeDateRange("2026-02-28", "2026-03-01")).toEqual({
    from: new Date(2026, 1, 28).getTime(),
    to: new Date(2026, 2, 2).getTime(),
  });
  expect(() => parseScopeDateRange("2026-02-30", "2026-03-01")).toThrow();
  expect(() => parseScopeDateRange("2026-03-02", "2026-03-01")).toThrow();
});

test("shortcut preserves task type and opaque ids without changing workspace selection", () => {
  expect(scopeRoute("host/a", { taskId: "same/id", taskType: "lark-command" })).toEqual({
    pathname: "/settings/hosts/[serverId]/token-statistics",
    params: { serverId: "host/a", taskId: "same/id", taskType: "lark-command", scope: "task" },
  });
});
