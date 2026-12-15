import { createRequire } from "node:module";
import { expect, test } from "vitest";
import * as commands from "./command-messages.js";
import {
  LarkCommandConfigCreateInputSchema,
  LarkCommandConfigSchema,
  LarkCommandExecutionCreateInputSchema,
  LarkCommandExecutionSchema,
  LarkCommandExecutionUpdateInputSchema,
} from "./command-types.js";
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

const userIdentity = { type: "user", accountId: "account" };
const commandSettings = {
  identity: userIdentity,
  targetMode: "inherit",
  replyMode: "quote",
  replyMentionSender: false,
  replySignature: "【值班助手】",
  voiceMessageEnabled: true,
  answerEvaluationEnabled: false,
  autoArchiveAgent: true,
  autoDeleteAgent: false,
  autoArchiveDays: 0,
};
const userInput = {
  name: input.name,
  description: input.description,
  command: input.command,
  enabled: input.enabled,
  target: input.target,
  prompt: input.prompt,
  ...commandSettings,
};
const identitySnapshot = {
  read: userIdentity,
  reply: userIdentity,
  configUpdatedAt: "now",
  readAccountVersion: 1,
  replyAccountVersion: 2,
  readUserId: "reader",
  replyUserId: "replier",
  readRegion: "feishu",
  replyRegion: "lark",
};
const identityDelivery = {
  requestId: "delivery",
  chatId: "chat",
  body: "Answer",
  status: "sent",
  messageId: "reply",
  error: null,
};

test("accepts legacy bot configs and user identity configs without botId", () => {
  expect(LarkCommandConfigCreateInputSchema.parse(input)).toEqual(input);
  expect(LarkCommandConfigCreateInputSchema.parse(userInput)).toEqual(userInput);
});

test.each([undefined, "", "【机器人代答】", "【值班助手】"])(
  "answer label %s survives protocol messages",
  (replySignature) => {
    const create = {
      type: "channel.lark.command.create.request",
      requestId: "req",
      config: { ...input, replySignature },
    };
    expect(SessionInboundMessageSchema.parse(create)).toEqual(create);
    const update = {
      type: "channel.lark.command.update.request",
      requestId: "req",
      id: "config",
      config: { replySignature },
    };
    expect(SessionInboundMessageSchema.parse(update)).toEqual(update);
    expect(LarkCommandConfigSchema.parse({ ...config, replySignature }).replySignature).toBe(
      replySignature,
    );
  },
);

test("answer labels have a bounded length without making legacy fields required", () => {
  expect(
    LarkCommandConfigCreateInputSchema.safeParse({ ...input, replySignature: "x".repeat(1000) })
      .success,
  ).toBe(true);
  expect(
    LarkCommandConfigCreateInputSchema.safeParse({ ...input, replySignature: "x".repeat(1001) })
      .success,
  ).toBe(false);
});

test("preserves inheritance, reply and retention settings in Session create and partial update", () => {
  const create = {
    type: "channel.lark.command.create.request",
    requestId: "req",
    config: { ...input, ...commandSettings },
  };
  expect(SessionInboundMessageSchema.parse(create)).toEqual(create);
  const update = {
    type: "channel.lark.command.update.request",
    requestId: "req",
    id: "config",
    config: { ...commandSettings, targetMode: "custom", autoArchiveDays: Number.MAX_SAFE_INTEGER },
  };
  expect(SessionInboundMessageSchema.parse(update)).toEqual(update);
});

test.each([-1, 0.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])(
  "rejects invalid archive days %s",
  (autoArchiveDays) => {
    expect(
      LarkCommandConfigCreateInputSchema.safeParse({ ...input, autoArchiveDays }).success,
    ).toBe(false);
  },
);

test("requires a structural target and validates identity and optional command settings", () => {
  expect(
    LarkCommandConfigCreateInputSchema.safeParse({ ...userInput, target: undefined }).success,
  ).toBe(false);
  const inherited = { ...userInput, target: { kind: "workspace", cwd: null, workspaceId: null } };
  expect(LarkCommandConfigCreateInputSchema.parse(inherited)).toEqual(inherited);
  for (const invalid of [
    { botId: "" },
    { identity: { type: "user", accountId: "" } },
    { identity: { type: "bot", botId: "" } },
    { identity: { type: "future" } },
    { targetMode: "future" },
    { replyMode: "future" },
    { replyMentionSender: "false" },
    { voiceMessageEnabled: "true" },
    { answerEvaluationEnabled: "false" },
    { autoArchiveAgent: "true" },
    { autoDeleteAgent: "false" },
  ]) {
    expect(LarkCommandConfigCreateInputSchema.safeParse({ ...input, ...invalid }).success).toBe(
      false,
    );
  }
});

test.each([userIdentity, { type: "bot", botId: "bot" }])(
  "preserves $type identity filters through both Session list requests",
  (identity) => {
    for (const operation of ["list", "execution.list"]) {
      const request = {
        type: `channel.lark.command.${operation}.request`,
        requestId: "req",
        botId: "bot",
        ...(operation === "execution.list" ? { configId: "config" } : {}),
        identity,
      };
      expect(SessionInboundMessageSchema.parse(request)).toEqual(request);
      expect(
        SessionInboundMessageSchema.safeParse({
          ...request,
          identity: { type: "user", accountId: "" },
        }).success,
      ).toBe(false);
    }
  },
);

test("preserves execution identity snapshots and delivery through creation and Session lists", () => {
  const identified = { ...execution, identity: identitySnapshot, identityDelivery };
  expect(LarkCommandExecutionSchema.parse(identified)).toEqual(identified);
  expect(LarkCommandExecutionCreateInputSchema.parse(identified)).toMatchObject({
    identity: identitySnapshot,
    identityDelivery,
  });
  const response = {
    type: "channel.lark.command.execution.list.response",
    payload: { requestId: "req", executions: [identified], error: null },
  };
  expect(SessionOutboundMessageSchema.parse(response)).toEqual(response);
});

test("preserves delivery in partial execution updates", () => {
  const update = { status: "completed", identityDelivery };
  expect(LarkCommandExecutionUpdateInputSchema.parse(update)).toEqual(update);
  expect(LarkCommandExecutionUpdateInputSchema.parse({ identityDelivery })).toEqual({
    identityDelivery,
  });
  expect(LarkCommandExecutionUpdateInputSchema.parse({ status: "running" })).toEqual({
    status: "running",
  });
  expect(
    LarkCommandExecutionUpdateInputSchema.safeParse({
      identityDelivery: { ...identityDelivery, status: "future" },
    }).success,
  ).toBe(false);
});

test("validates execution identities using the existing structural schemas", () => {
  expect(
    LarkCommandExecutionSchema.safeParse({
      ...execution,
      identity: { ...identitySnapshot, readAccountVersion: 0 },
    }).success,
  ).toBe(false);
  expect(
    LarkCommandExecutionSchema.safeParse({
      ...execution,
      identityDelivery: { ...identityDelivery, requestId: "" },
    }).success,
  ).toBe(false);
});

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

test("preserves optional user command and inheritance features while tolerating unknown features", () => {
  const info = { status: "server_info", serverId: "server", hostname: null, version: null };
  const features = { larkUserCommandTasks: true, larkCommandConfigInheritance: false };
  expect(
    ServerInfoStatusPayloadSchema.parse({
      ...info,
      features: { ...features, futureFeature: true },
    }),
  ).toEqual({ ...info, features });
  const message = { type: "status", payload: { ...info, features } };
  expect(SessionOutboundMessageSchema.parse(message)).toEqual(message);
  expect(ServerInfoStatusPayloadSchema.parse({ ...info, features: {} })).toEqual({
    ...info,
    features: {},
  });
});

test("built AOT preserves user command settings, execution identity and delivery", () => {
  const require = createRequire(import.meta.url);
  const {
    validateWSOutboundMessage,
  }: typeof import("../../validation/ws-outbound.js") = require("../../../dist/validation/ws-outbound.js");
  const userConfig = { ...userInput, id: "config", createdAt: "now", updatedAt: "now" };
  const identified = {
    ...execution,
    configurationSnapshot: userConfig,
    identity: identitySnapshot,
    identityDelivery,
  };
  const messages = [
    { type: "channel.lark.command.changed", payload: { configs: [userConfig] } },
    {
      type: "channel.lark.command.execution.list.response",
      payload: { requestId: "req", error: null, executions: [identified] },
    },
    {
      type: "status",
      payload: {
        status: "server_info",
        serverId: "server",
        hostname: null,
        version: null,
        features: { larkUserCommandTasks: true, larkCommandConfigInheritance: true },
      },
    },
  ];
  for (const message of messages) {
    const envelope = { type: "session", message };
    const parsed = validateWSOutboundMessage(envelope);
    expect(parsed.success && parsed.data).toEqual(envelope);
  }
  expect(
    validateWSOutboundMessage({
      type: "session",
      message: {
        type: "channel.lark.command.execution.list.response",
        payload: {
          requestId: "req",
          error: null,
          executions: [{ ...identified, identityDelivery: { ...identityDelivery, chatId: "" } }],
        },
      },
    }).success,
  ).toBe(false);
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
