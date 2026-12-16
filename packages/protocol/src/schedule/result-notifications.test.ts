import { expect, it } from "vitest";
import { SessionInboundMessageSchema } from "../messages.js";
import {
  ScheduleCreateRequestSchema,
  ScheduleUpdateRequestSchema,
} from "./extended-rpc-schemas.js";
import { ScheduleResultNotificationSchema } from "./result-notifications.js";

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
