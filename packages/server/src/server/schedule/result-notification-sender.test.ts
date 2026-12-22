import { expect, it, vi } from "vitest";
import { createScheduleNotificationSender } from "./result-notification-sender.js";
import { ScheduleNotificationUnknownError } from "./result-notification-delivery.js";
import { LarkScheduledNotificationUnknownError } from "../channels/lark/lark-scheduled-notification.js";

it.each([
  { type: "user" as const, accountId: "a" },
  { type: "bot" as const, botId: "b" },
])("routes Lark notifications with %j identity", async (identity) => {
  const lark = { sendScheduledText: vi.fn(async () => ({ messageId: "m" })) };
  const wecom = { sendScheduledText: vi.fn() };
  await createScheduleNotificationSender(
    lark,
    wecom,
  )({
    destination: { channel: "lark", identity, chatId: "chat" },
    text: "result",
    requestId: "run",
  });
  expect(lark.sendScheduledText).toHaveBeenCalledWith({
    identity,
    chatId: "chat",
    text: "result",
    requestId: "run",
  });
  expect(wecom.sendScheduledText).not.toHaveBeenCalled();
});
it("routes Wecom through its existing bot service and preserves uncertainty", async () => {
  const lark = { sendScheduledText: vi.fn() };
  const wecom = {
    sendScheduledText: vi.fn(async () => {
      throw new Error("wecom_delivery_uncertain");
    }),
  };
  await expect(
    createScheduleNotificationSender(
      lark,
      wecom,
    )({
      destination: { channel: "wecom", botId: "b", chatId: "chat" },
      text: "result",
      requestId: "run",
    }),
  ).rejects.toBeInstanceOf(ScheduleNotificationUnknownError);
  expect(wecom.sendScheduledText).toHaveBeenCalledWith("b", {
    chatId: "chat",
    text: "result",
    requestId: "run",
  });
});
it("maps uncertain Lark delivery to the persisted unknown state", async () => {
  const lark = {
    sendScheduledText: vi.fn(async () => {
      throw new LarkScheduledNotificationUnknownError("missing ACK");
    }),
  };
  const wecom = { sendScheduledText: vi.fn() };
  await expect(
    createScheduleNotificationSender(
      lark,
      wecom,
    )({
      destination: { channel: "lark", identity: { type: "bot", botId: "b" }, chatId: "oc_c" },
      text: "result",
      requestId: "run",
    }),
  ).rejects.toBeInstanceOf(ScheduleNotificationUnknownError);
});

it("forwards private/group target metadata and mentions to Lark", async () => {
  const lark = {
    sendScheduledText: vi.fn(async () => ({ messageId: "m" })),
    sendScheduledNotification: vi.fn(async () => ({ messageId: "card" })),
  };
  const wecom = { sendScheduledText: vi.fn() };
  const mentions = [
    { id: "42", name: "张三" },
    { id: "43", name: "李四" },
  ];
  await createScheduleNotificationSender(
    lark,
    wecom,
  )({
    destination: {
      channel: "lark",
      identity: { type: "user", accountId: "a" },
      chatId: "123",
      chatType: "group",
      mentions,
    },
    text: "结果",
    requestId: "run",
  });
  expect(lark.sendScheduledText).toHaveBeenCalledWith({
    identity: { type: "user", accountId: "a" },
    chatId: "123",
    chatType: "group",
    mentions,
    text: "结果",
    requestId: "run",
  });
  await createScheduleNotificationSender(
    lark,
    wecom,
  )({
    destination: {
      channel: "lark",
      identity: { type: "bot", botId: "b" },
      chatId: "oc_group",
      chatType: "group",
      mentions: [{ id: "ou_1", name: "Alice" }],
    },
    text: "结果",
    requestId: "run",
    notification: {
      destination: {
        channel: "lark",
        identity: { type: "bot", botId: "b" },
        chatId: "oc_group",
        chatType: "group",
        mentions: [{ id: "ou_1", name: "Alice" }],
      },
      condition: "always",
      content: "result",
    },
  });
  expect(lark.sendScheduledNotification).toHaveBeenCalledWith({
    identity: { type: "bot", botId: "b" },
    chatId: "oc_group",
    chatType: "group",
    mentions: [{ id: "ou_1", name: "Alice" }],
    text: "结果",
    requestId: "run",
    scheduleId: undefined,
    runId: undefined,
    agentId: null,
    answerEvaluationEnabled: null,
    answerCardActions: null,
  });
});

it("passes frozen bot card policy and run attribution to scheduled notifications", async () => {
  const lark = {
    sendScheduledText: vi.fn(),
    sendScheduledNotification: vi.fn(async () => ({ messageId: "card-msg" })),
  };
  const wecom = { sendScheduledText: vi.fn() };
  const notification = {
    destination: {
      channel: "lark" as const,
      identity: { type: "bot" as const, botId: "b" },
      chatId: "oc_c",
    },
    condition: "always" as const,
    content: "result" as const,
    answerEvaluationEnabled: true,
    answerCardActions: [
      { id: "ok", type: "rating" as const, rating: "positive" as const, label: "满意" },
    ],
  };
  await expect(
    createScheduleNotificationSender(
      lark,
      wecom,
    )({
      destination: notification.destination,
      text: "结果",
      requestId: "run",
      scheduleId: "sched",
      runId: "run",
      agentId: "agent",
      notification,
    }),
  ).resolves.toEqual({ messageId: "card-msg" });
  expect(lark.sendScheduledNotification).toHaveBeenCalledWith({
    identity: { type: "bot", botId: "b" },
    chatId: "oc_c",
    text: "结果",
    requestId: "run",
    scheduleId: "sched",
    runId: "run",
    agentId: "agent",
    answerEvaluationEnabled: true,
    answerCardActions: notification.answerCardActions,
  });
  expect(lark.sendScheduledText).not.toHaveBeenCalled();
});
