import type { LarkSubstituteTask } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

export const LARK_SUBSTITUTE_MANUAL_REPLY_REASON = "本人已手动回复，替身不再重复回答";

function messageTime(value: number): number {
  return value > 0 && value < 1e12 ? value * 1000 : value;
}

export function larkSubstituteWaitWindow(
  task: LarkSubstituteTask,
  source: NormalizedLarkMessageEvent,
): { start: Date; end: Date } | null {
  if (task.status !== "pending" || !task.scheduledAt) return null;
  const start = messageTime(source.createTime ?? Date.parse(task.updatedAt));
  const end = Date.parse(task.scheduledAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
  return { start: new Date(start), end: new Date(end) };
}

export function isLarkSubstituteManualReply(
  event: NormalizedLarkMessageEvent,
  source: NormalizedLarkMessageEvent,
  ownerId: string,
  window: { start: Date; end: Date },
): boolean {
  if (
    event.chatId !== source.chatId ||
    event.messageId === source.messageId ||
    event.openId !== ownerId ||
    event.senderType === "app" ||
    event.rawMessage?.status === 2 ||
    event.rawMessage?.cardStreaming === true ||
    event.createTime == null
  )
    return false;
  const time = messageTime(event.createTime);
  return time >= window.start.getTime() && time <= window.end.getTime();
}
