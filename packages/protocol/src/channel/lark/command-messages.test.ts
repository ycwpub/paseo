import { createRequire } from "node:module";
import { expect, test } from "vitest";
import * as commands from "./command-messages.js";
import { LarkCommandConfigSchema, LarkCommandExecutionSchema } from "./command-types.js";
import {
  ServerInfoStatusPayloadSchema,
  SessionEventSubscriptionSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "../../messages.js";
import * as publicResources from "../../extension-resource-exports.js";
import { safeParseSkippingUnknownVariants } from "../../validation/unknown-variants.js";

const input = {
  name: "Alert",
  description: "Investigate",
  botId: "bot",
  command: " /C1 ",
  enabled: false,
  target: {
    kind: "workspace",
    cwd: "/repo",
    workspaceId: null,
    projectId: "project",
    provider: "codex",
    model: "model",
    modeId: "mode",
    thinkingOptionId: "high",
  },
  prompt: "Read only",
};
const config = { ...input, id: "config", createdAt: "now", updatedAt: "now" };
const execution = {
  id: "execution",
  configId: "config",
  messageId: "message",
  request: "Investigate",
  attachments: [{ type: "image", imageKey: "image" }],
  chatId: "chat",
  chatName: null,
  rootId: "root",
  threadId: "thread",
  senderOpenId: null,
  senderName: null,
  configurationSnapshot: config,
  status: "pending",
  agentId: null,
  result: null,
  error: null,
  startedAt: null,
  completedAt: null,
  replyMessageId: null,
  createdAt: "now",
  updatedAt: "now",
};

test("registers command changes as owned session events", () => {
  expect(SessionEventSubscriptionSchema.safeParse("channel.lark.command.changed").success).toBe(
    true,
  );
});

test("exports independent command schemas from the public resource surface", () => {
  for (const [name, schema] of Object.entries({
    ...commands,
    LarkCommandConfigSchema,
    LarkCommandExecutionSchema,
  }))
    expect(Reflect.get(publicResources, name)).toBe(schema);
});

test.each([
  ["list", { botId: "bot" }, { configs: [config] }],
  ["create", { config: input }, { config, configs: [config] }],
  ["update", { id: "config", config: { enabled: true } }, { config, configs: [config] }],
  ["delete", { id: "config" }, { deleted: true, configs: [] }],
  ["execution.list", { configId: "config", botId: "bot" }, { executions: [execution] }],
  [
    "execution.pause",
    { configId: "config", executionIds: ["execution"] },
    { executions: [execution], pausedExecutionIds: ["execution"] },
  ],
  [
    "execution.delete",
    { configId: "config", executionIds: ["execution"] },
    { executions: [], deletedExecutionIds: ["execution"] },
  ],
])("registers paired %s RPC messages", (operation, fields, output) => {
  const request = {
    type: `channel.lark.command.${operation}.request`,
    requestId: "req",
    ...fields,
  };
  const response = {
    type: `channel.lark.command.${operation}.response`,
    payload: { requestId: "req", error: null, ...output },
  };
  expect(SessionInboundMessageSchema.safeParse(request).success).toBe(true);
  expect(SessionOutboundMessageSchema.safeParse(response).success).toBe(true);
});

test("leaves business normalization to the store and keeps target settings", () => {
  const request = commands.LarkCommandCreateRequestSchema.parse({
    type: "channel.lark.command.create.request",
    requestId: "req",
    config: input,
  });
  expect(request.config).toEqual(input);
  expect(
    commands.LarkCommandUpdateRequestSchema.safeParse({
      type: "channel.lark.command.update.request",
      requestId: "req",
      id: "config",
      config: { enabled: true },
    }).success,
  ).toBe(true);
});

test("bounds execution selection and carries authoritative changed lists", () => {
  for (const schema of [
    commands.LarkCommandExecutionPauseRequestSchema,
    commands.LarkCommandExecutionDeleteRequestSchema,
  ]) {
    const type = schema.shape.type.value;
    expect(schema.safeParse({ type, requestId: "req", executionIds: [] }).success).toBe(false);
    expect(
      schema.safeParse({ type, requestId: "req", executionIds: Array(501).fill("id") }).success,
    ).toBe(false);
  }
  const changed = { type: "channel.lark.command.changed", payload: { configs: [config] } };
  expect(SessionOutboundMessageSchema.safeParse(changed).success).toBe(true);
  expect(
    SessionOutboundMessageSchema.safeParse({ ...changed, payload: { configs: [] } }).success,
  ).toBe(true);
});

test("skips future list variants but rejects malformed known executions", () => {
  const response = {
    type: "channel.lark.command.execution.list.response",
    payload: {
      requestId: "req",
      executions: [execution, { ...execution, status: "future" }],
      error: null,
    },
  };
  const parsed = safeParseSkippingUnknownVariants(SessionOutboundMessageSchema, response);
  expect(parsed.success && parsed.data).toEqual({
    ...response,
    payload: { ...response.payload, executions: [execution] },
  });
  expect(
    safeParseSkippingUnknownVariants(SessionOutboundMessageSchema, {
      ...response,
      payload: { ...response.payload, executions: [{ ...execution, request: 42 }] },
    }).success,
  ).toBe(false);
  const changed = {
    type: "channel.lark.command.changed",
    payload: { configs: [config, { ...config, target: { kind: "future" } }] },
  };
  const configs = safeParseSkippingUnknownVariants(SessionOutboundMessageSchema, changed);
  expect(configs.success && configs.data).toEqual({ ...changed, payload: { configs: [config] } });
});

test("adds an optional capability without requiring it from old hosts", () => {
  const info = { status: "server_info", serverId: "server" };
  expect(ServerInfoStatusPayloadSchema.safeParse(info).success).toBe(true);
  expect(
    ServerInfoStatusPayloadSchema.parse({ ...info, features: { larkCommandTasks: true } }),
  ).toMatchObject({ features: { larkCommandTasks: true } });
});

test("validates command pushes and evolving execution lists through built AOT", () => {
  // Native loading avoids transforming the entire generated validator in this focused test.
  const require = createRequire(import.meta.url);
  const {
    validateWSOutboundMessage,
  }: typeof import("../../validation/ws-outbound.js") = require("../../../dist/validation/ws-outbound.js");
  const changed = { type: "channel.lark.command.changed", payload: { configs: [config] } };
  expect(validateWSOutboundMessage({ type: "session", message: changed }).success).toBe(true);
  const message = {
    type: "channel.lark.command.execution.list.response",
    payload: {
      requestId: "req",
      error: null,
      executions: [execution, { ...execution, status: "future" }],
    },
  };
  const parsed = validateWSOutboundMessage({ type: "session", message });
  expect(parsed.success && parsed.data).toEqual({
    type: "session",
    message: { ...message, payload: { ...message.payload, executions: [execution] } },
  });
  expect(
    validateWSOutboundMessage({
      type: "session",
      message: {
        ...message,
        payload: { ...message.payload, executions: [{ ...execution, request: 42 }] },
      },
    }).success,
  ).toBe(false);
});
