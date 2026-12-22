import { expect, it } from "vitest";
import { SessionInboundMessageSchema } from "../messages.js";
import {
  ScheduleCreateRequestSchema,
  ScheduleUpdateRequestSchema,
} from "./extended-rpc-schemas.js";
import {
  ScheduleResultNotificationSchema,
  validateScheduleNotification,
} from "./result-notifications.js";

const notification = {
  destination: { channel: "wecom", botId: "bot", chatId: "chat" },
  condition: "always",
  content: "result",
};
it("preserves optional result notifications in the actual Bash create wire schema", () => {
  const message = {
    type: "schedule/create",
    requestId: "r",
    prompt: "echo ok",
    cadence: { type: "every", everyMs: 60000 },
    target: { type: "bash", config: { cwd: "/tmp" } },
    resultNotification: notification,
  };
  expect(SessionInboundMessageSchema.parse(message)).toMatchObject({
    resultNotification: notification,
  });
  const { resultNotification: _notification, ...legacy } = message;
  expect(ScheduleCreateRequestSchema.parse(legacy)).toEqual(legacy);
});
it("update can disable notifications or preserve omitted fields", () => {
  expect(
    ScheduleUpdateRequestSchema.parse({
      type: "schedule/update",
      requestId: "r",
      scheduleId: "s",
      resultNotification: null,
    }),
  ).toHaveProperty("resultNotification", null);
  expect(
    ScheduleUpdateRequestSchema.parse({ type: "schedule/update", requestId: "r", scheduleId: "s" }),
  ).not.toHaveProperty("resultNotification");
});
it("supports all three identity namespaces", () => {
  for (const destination of [
    { channel: "lark", identity: { type: "user", accountId: "a" }, chatId: "123" },
    { channel: "lark", identity: { type: "bot", botId: "b" }, chatId: "oc_c" },
    notification.destination,
  ])
    expect(ScheduleResultNotificationSchema.parse({ ...notification, destination })).toMatchObject({
      destination,
    });
});
it("registers preview as a pure wire message", () => {
  expect(
    SessionInboundMessageSchema.parse({
      type: "schedule.notification.preview.request",
      requestId: "r",
      config: notification,
      context: { taskName: "task", result: "ok", status: "succeeded", error: "" },
    }).type,
  ).toBe("schedule.notification.preview.request");
});

it("parses multiple targets with private chats and group mentions", () => {
  const destination = {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "123",
    label: "测试群",
    chatType: "group" as const,
    mentions: [
      { id: "42", name: "张三" },
      { id: "43", name: "李四" },
    ],
  };
  const config = {
    ...notification,
    destination,
    targets: [
      destination,
      {
        channel: "lark" as const,
        identity: { type: "user" as const, accountId: "a" },
        chatId: "456",
        chatType: "private" as const,
      },
    ],
  };
  expect(ScheduleResultNotificationSchema.parse(config)).toEqual(config);
});
it("rejects mentions on private targets and duplicate destinations", () => {
  expect(() =>
    validateScheduleNotification({
      ...notification,
      destination: {
        channel: "lark",
        identity: { type: "user", accountId: "a" },
        chatId: "456",
        chatType: "private",
        mentions: [{ id: "42", name: "张三" }],
      },
    }),
  ).toThrow("私聊通知方不能 @ 用户");
  expect(() =>
    validateScheduleNotification({
      ...notification,
      destination: {
        channel: "lark",
        identity: { type: "user", accountId: "a" },
        chatId: "123",
        chatType: "group",
      },
      targets: [
        {
          channel: "lark",
          identity: { type: "user", accountId: "a" },
          chatId: "123",
          chatType: "group",
        },
        {
          channel: "lark",
          identity: { type: "user", accountId: "a" },
          chatId: "123",
          chatType: "private",
        },
      ],
    }),
  ).toThrow("通知方不能重复");
});
it("validates mention namespaces and target identity consistency", () => {
  expect(() =>
    validateScheduleNotification({
      ...notification,
      destination: {
        channel: "lark",
        identity: { type: "user", accountId: "a" },
        chatId: "123",
        chatType: "group",
        mentions: [{ id: "ou_user", name: "张三" }],
      },
    }),
  ).toThrow("数字用户 ID");
  const first = {
    channel: "lark" as const,
    identity: { type: "user" as const, accountId: "a" },
    chatId: "123",
    chatType: "group" as const,
  };
  expect(() =>
    validateScheduleNotification({
      ...notification,
      destination: first,
      targets: [
        first,
        {
          channel: "lark",
          identity: { type: "user", accountId: "b" },
          chatId: "456",
          chatType: "private",
        },
      ],
    }),
  ).toThrow("所有通知方必须使用同一发送身份");
});

it("preserves frozen bot card policy on result notifications and validates actions", () => {
  const config = {
    ...notification,
    destination: { channel: "lark", identity: { type: "bot", botId: "b" }, chatId: "oc_c" },
    answerEvaluationEnabled: true,
    answerCardActions: [
      { id: "ok", type: "rating", rating: "positive", label: "满意" },
      { id: "docs", type: "link", label: "文档", url: "https://example.com" },
    ],
  };
  expect(ScheduleResultNotificationSchema.parse(config)).toEqual(config);
  expect(() =>
    validateScheduleNotification({
      ...config,
      answerCardActions: [
        { id: "dup", type: "rating", rating: "positive", label: "A" },
        { id: "dup", type: "link", label: "B", url: "https://example.com" },
      ],
    }),
  ).toThrow("按钮 ID 不能重复");
  expect(
    ScheduleResultNotificationSchema.parse({
      ...config,
      answerEvaluationEnabled: null,
      answerCardActions: [],
    }),
  ).toMatchObject({ answerEvaluationEnabled: null, answerCardActions: [] });
});
