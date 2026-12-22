import {
  ScheduleNotificationUnknownError,
  type ScheduleNotificationSender,
} from "./result-notification-delivery.js";
import type { LarkChannelService } from "../channels/lark/lark-channel-service.js";
import type { WecomChannelManagement } from "../channels/wecom/wecom-management.js";
import { LarkScheduledNotificationUnknownError } from "../channels/lark/lark-scheduled-notification.js";

export function createScheduleNotificationSender(
  lark: Pick<LarkChannelService, "sendScheduledText"> &
    Partial<Pick<LarkChannelService, "sendScheduledNotification">>,
  wecom: Pick<WecomChannelManagement, "sendScheduledText">,
): ScheduleNotificationSender {
  return async ({ destination, text, requestId, scheduleId, runId, agentId, notification }) => {
    const target = {
      ...(destination.chatType ? { chatType: destination.chatType } : {}),
      ...(destination.mentions?.length ? { mentions: destination.mentions } : {}),
    };
    try {
      if (destination.channel === "lark") {
        if (destination.identity.type === "bot" && lark.sendScheduledNotification) {
          return await lark.sendScheduledNotification({
            identity: destination.identity,
            chatId: destination.chatId,
            text,
            requestId,
            ...target,
            scheduleId,
            runId,
            agentId: agentId ?? null,
            answerEvaluationEnabled: notification?.answerEvaluationEnabled ?? null,
            answerCardActions: notification?.answerCardActions ?? null,
          });
        }
        return await lark.sendScheduledText({
          identity: destination.identity,
          chatId: destination.chatId,
          text,
          requestId,
          ...target,
        });
      }
      return await wecom.sendScheduledText(destination.botId, {
        chatId: destination.chatId,
        text,
        requestId,
      });
    } catch (error) {
      if (error instanceof LarkScheduledNotificationUnknownError)
        throw new ScheduleNotificationUnknownError(error.message);
      if (error instanceof Error && error.message === "wecom_delivery_uncertain")
        throw new ScheduleNotificationUnknownError("企业微信通知发送结果未知；不会自动重发");
      throw error;
    }
  };
}
