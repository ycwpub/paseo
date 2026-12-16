import { expect, it } from "vitest";
import { LarkApiError } from "./lark-api-request.js";
import {
  confirmLarkScheduledNotification,
  LarkScheduledNotificationUnknownError,
} from "./lark-scheduled-notification.js";

it("preserves platform confirmation", async () => {
  await expect(
    confirmLarkScheduledNotification(
      async () => ({ messageId: "123" }),
      (id) => /^\d+$/.test(id),
    ),
  ).resolves.toEqual({ messageId: "123" });
});
it.each([null, "", "invalid"])("missing confirmation %s is unknown", async (messageId) => {
  await expect(
    confirmLarkScheduledNotification(
      async () => ({ messageId }),
      (id) => /^\d+$/.test(id),
    ),
  ).rejects.toBeInstanceOf(LarkScheduledNotificationUnknownError);
});
it.each([
  new Error("connection reset"),
  new LarkApiError("timeout", { code: null, logId: null, retryAfterMs: null, httpStatus: 504 }),
])("transport uncertainty is preserved", async (error) => {
  await expect(
    confirmLarkScheduledNotification(async () => {
      throw error;
    }, Boolean),
  ).rejects.toBeInstanceOf(LarkScheduledNotificationUnknownError);
});
it("explicit platform rejection remains failed", async () => {
  const error = new LarkApiError("permission denied", {
    code: 99991672,
    logId: null,
    retryAfterMs: null,
  });
  await expect(
    confirmLarkScheduledNotification(async () => {
      throw error;
    }, Boolean),
  ).rejects.toBe(error);
});
