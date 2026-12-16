import { LarkApiError } from "./lark-api-request.js";

export class LarkScheduledNotificationUnknownError extends Error {}

/** Preflight checks belong outside this boundary; a missing ACK cannot prove failure. */
export async function confirmLarkScheduledNotification(
  send: () => Promise<{ messageId: string | null }>,
  validMessageId: (value: string) => boolean,
): Promise<{ messageId: string }> {
  try {
    const result = await send();
    if (typeof result.messageId !== "string" || !validMessageId(result.messageId)) {
      throw new LarkScheduledNotificationUnknownError("飞书通知缺少发送确认；不会自动重发");
    }
    return { messageId: result.messageId };
  } catch (error) {
    if (error instanceof LarkScheduledNotificationUnknownError) throw error;
    if (error instanceof LarkApiError && error.code !== null && error.code !== 0) throw error;
    if (
      error instanceof LarkApiError &&
      error.httpStatus !== null &&
      error.httpStatus >= 400 &&
      error.httpStatus < 500 &&
      error.httpStatus !== 408
    )
      throw error;
    throw new LarkScheduledNotificationUnknownError("飞书通知发送结果未知；不会自动重发");
  }
}
