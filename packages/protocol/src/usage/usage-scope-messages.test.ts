import { expect, test } from "vitest";
import { ServerInfoStatusPayloadSchema, SessionInboundMessageSchema } from "../messages.js";
import { UsageQuerySchema } from "./usage-messages.js";
import { UsageScopeQuerySchema } from "./usage-scope-messages.js";

test("scope capability is optional and legacy usage queries remain valid and strict", () => {
  expect(
    ServerInfoStatusPayloadSchema.parse({ status: "server_info", serverId: "host" }).features,
  ).toBeUndefined();
  expect(
    ServerInfoStatusPayloadSchema.parse({
      status: "server_info",
      serverId: "host",
      features: { usageAnalytics: true, usageScopes: true },
    }).features?.usageScopes,
  ).toBe(true);
  expect(UsageQuerySchema.safeParse({ from: 0, to: 1 }).success).toBe(true);
  expect(UsageQuerySchema.safeParse({ from: 0, to: 1, taskId: "new" }).success).toBe(false);
  expect(
    SessionInboundMessageSchema.safeParse({
      type: "usage.scopes.query.request",
      requestId: "q",
      query: { from: 0, to: 1, scope: "task", taskId: "record", taskType: "group-handler" },
    }).success,
  ).toBe(true);
});
test("only complete task identities are accepted and unknown filters are explicit", () => {
  expect(
    UsageScopeQuerySchema.safeParse({ from: 0, to: 1, scope: "task", taskId: "record" }).success,
  ).toBe(false);
  expect(
    UsageScopeQuerySchema.safeParse({ from: 0, to: 1, scope: "task", taskType: "agent" }).success,
  ).toBe(false);
  expect(
    UsageScopeQuerySchema.safeParse({
      from: 0,
      to: 1,
      scope: "task",
      taskId: null,
      botId: null,
      projectId: null,
    }).success,
  ).toBe(true);
  expect(UsageScopeQuerySchema.safeParse({ from: 1, to: 1, scope: "project" }).success).toBe(false);
});
