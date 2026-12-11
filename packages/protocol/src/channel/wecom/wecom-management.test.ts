import { expect, test } from "vitest";
import { SessionInboundMessageSchema, SessionOutboundMessageSchema } from "../../messages.js";
import { validateWSOutboundMessage } from "../../validation/ws-outbound.js";
import { WecomAutomationRuleTreeSchema } from "./wecom-management-schemas.js";

const request = (operation: unknown) =>
  SessionInboundMessageSchema.safeParse({
    type: "channel.wecom.manage.request",
    requestId: "r",
    operation,
  });
test("registers management operations and validates identifiers and task trees", () => {
  expect(request({ action: "list" }).success).toBe(true);
  expect(
    request({ action: "apply", botKey: "existing", options: { existing: true } }).success,
  ).toBe(true);
  expect(request({ action: "deleteBot", botKey: "" }).success).toBe(false);
  expect(request({ action: "saveBot", config: { allowedUsers: ["*"] } }).success).toBe(false);
  const task = {
    id: "t",
    botKey: "b",
    kind: "proxy",
    name: "task",
    enabled: true,
    prompt: "reply",
  };
  expect(request({ action: "saveTask", task }).success).toBe(true);
  expect(
    request({
      action: "saveTask",
      task: { ...task, whitelist: { id: "r", type: "and", children: [] } },
    }).success,
  ).toBe(false);
});
test("management snapshots strip credentials and preserve optional capability", () => {
  const response = SessionOutboundMessageSchema.parse({
    type: "channel.wecom.manage.response",
    payload: {
      requestId: "r",
      error: null,
      tasks: [],
      logs: [],
      application: null,
      bots: [
        {
          botKey: "b",
          config: {
            botId: "id",
            enabled: false,
            hasSecret: true,
            secret: "private",
            modeId: "mode",
            thinkingOptionId: "high",
          },
          status: { state: "disabled", message: "", error: null, botId: "id" },
        },
      ],
    },
  });
  expect(JSON.stringify(response)).not.toContain("private");
  expect(JSON.stringify(response)).toContain("thinkingOptionId");
  expect(
    SessionOutboundMessageSchema.parse({
      type: "status",
      payload: {
        status: "server_info",
        serverId: "s",
        hostname: null,
        version: null,
        features: { wecomChannelManagement: true },
      },
    }),
  ).toMatchObject({ payload: { features: { wecomChannelManagement: true } } });
});

test("bounded rule trees remain validated through generated management responses", () => {
  const leaf = {
    id: "leaf",
    type: "leaf",
    scope: "message",
    rule: { id: "rule", type: "contains", value: "hello" },
  };
  const response = (tree: unknown) =>
    validateWSOutboundMessage({
      type: "session",
      message: {
        type: "channel.wecom.manage.response",
        payload: {
          requestId: "r",
          error: null,
          bots: [],
          logs: [],
          application: null,
          tasks: [
            {
              id: "task",
              botKey: "bot",
              kind: "group",
              name: "name",
              enabled: true,
              prompt: "reply",
              whitelist: tree,
            },
          ],
        },
      },
    });
  expect(response(leaf).success).toBe(true);
  expect(response({ id: "root", type: "and", children: [] }).success).toBe(false);
  expect(response({ id: "root", type: "and", children: [leaf, leaf] }).success).toBe(false);
  let deep: unknown = leaf;
  for (let i = 0; i < 8; i++) deep = { id: `branch-${i}`, type: "and", children: [deep] };
  expect(response(deep).success).toBe(false);
  const cycle = { id: "cycle", type: "and", children: [] as unknown[] };
  cycle.children.push(cycle);
  expect(WecomAutomationRuleTreeSchema.safeParse(cycle).success).toBe(false);
});
