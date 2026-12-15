import type { LarkSubstituteTask } from "@getpaseo/protocol/messages";
import { normalizeLarkApiMessage, type NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { personalMentions } from "./lark-task-identity-adapter.js";

/** 恢复执行只回放最近 24 小时的任务；更老的消息此时再回复已经没有意义。 */
export const SUBSTITUTE_TASK_RESTORE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SUBSTITUTE_TASK_RESTORE_EXPIRED_REASON = "源消息超过 24 小时未处理，已标记过期";

type TaskRestoreAgeSource = Pick<LarkSubstituteTask, "rawMessage" | "createdAt">;

function numericTime(value: unknown): number {
  if (typeof value === "number") return value;
  if (typeof value === "string") return Number(value);
  return Number.NaN;
}

/** 任务对应的源消息时间；缺失时退回任务创建时间，两者都不可信则视为刚创建。 */
export function substituteTaskSourceTime(task: TaskRestoreAgeSource): number {
  const raw =
    task.rawMessage && typeof task.rawMessage === "object"
      ? (task.rawMessage as Record<string, unknown>)
      : {};
  const numeric = numericTime(raw.createTime ?? raw.create_time);
  if (Number.isFinite(numeric) && numeric > 0) return numeric < 1e12 ? numeric * 1000 : numeric;
  const created = Date.parse(task.createdAt);
  return Number.isFinite(created) ? created : Date.now();
}

export function isSubstituteTaskRestoreExpired(
  task: TaskRestoreAgeSource,
  now = Date.now(),
): boolean {
  return now - substituteTaskSourceTime(task) > SUBSTITUTE_TASK_RESTORE_MAX_AGE_MS;
}

/** 个人协议保存的 @ 列表是数字 user_id 数组；其他形态一律忽略，不猜构建。 */
function personalRawAtUserIds(raw: Record<string, unknown>): string[] {
  const value = raw.atUserIds;
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === "string" && id.length > 0)
    : [];
}

/**
 * 从已保存的任务还原一条消息事件，供恢复执行、重试等不需要重新拉取原消息的路径使用。
 * 个人会话（数字 chatId）的原始消息不是 OpenAPI 形状，@ 提及只能由 rawMessage 还原；
 * 缺了它群消息会被判定为未触发替身，整条任务会被静默跳过。
 */
export function taskMessageEvent(
  task: Pick<
    LarkSubstituteTask,
    "messageId" | "chatId" | "senderOpenId" | "senderName" | "content" | "rawMessage" | "createdAt"
  >,
): NormalizedLarkMessageEvent {
  const raw =
    task.rawMessage && typeof task.rawMessage === "object"
      ? (task.rawMessage as Record<string, unknown>)
      : {};
  if (/^\d+$/u.test(task.chatId))
    return {
      eventId: task.messageId,
      messageId: task.messageId,
      chatId: task.chatId,
      chatType: raw.chatType === 1 ? "p2p" : "group",
      openId: task.senderOpenId,
      unionId: null,
      displayName: task.senderName ?? "",
      topicName: "",
      text: task.content,
      mentions: personalMentions(personalRawAtUserIds(raw)),
      threadId: typeof raw.threadId === "string" ? raw.threadId : null,
      rootMessageId: typeof raw.rootId === "string" ? raw.rootId : null,
      parentMessageId: typeof raw.parentId === "string" ? raw.parentId : null,
      createTime: typeof raw.createTime === "number" ? raw.createTime : Date.parse(task.createdAt),
      rawMessage: raw,
    };
  const event = normalizeLarkApiMessage(task.rawMessage, task.chatId) ?? {
    eventId: task.messageId,
    messageId: task.messageId,
    chatId: task.chatId,
    chatType: "group",
    threadId: null,
    rootMessageId: null,
    openId: task.senderOpenId,
    unionId: null,
    displayName: task.senderName ?? "",
    topicName: "",
    text: task.content,
    rawMessage: task.rawMessage ?? undefined,
    createTime: Date.parse(task.createdAt),
  };
  return {
    ...event,
    openId: task.senderOpenId,
    createTime: typeof raw.createTime === "number" ? raw.createTime : event.createTime,
    displayName: task.senderName ?? event.displayName,
    text: task.content,
  };
}
