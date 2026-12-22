import { LarkApiError } from "./lark-api-request.js";

export class LarkScheduledNotificationUnknownError extends Error {}

export interface LarkScheduledNotificationMention {
  id: string;
  name: string;
}

function scheduledMentionName(mention: LarkScheduledNotificationMention): string {
  return mention.name.trim().replace(/^@+/u, "").trim() || mention.id;
}

/** 个人身份发送主动通知时把选中的群成员放在同一条富文本消息开头。 */
export function buildPersonalScheduledNotification(
  text: string,
  mentions: readonly LarkScheduledNotificationMention[] | undefined,
): {
  text: string;
  mentions?: Array<{ userId: string; content: string; offset: number }>;
} {
  if (!mentions?.length) return { text };
  let prefix = "";
  const formatted = mentions.map((mention) => {
    const content = scheduledMentionName(mention);
    const offset = prefix.length;
    prefix += `@${content} `;
    return { userId: mention.id, content, offset };
  });
  return { text: `${prefix}${text}`, mentions: formatted };
}

/** 机器人文本与卡片共用 <at user_id> 标记，卡片渲染会转换为卡片 Markdown 的 <at id>。 */
export function formatBotScheduledNotificationText(
  text: string,
  mentions: readonly LarkScheduledNotificationMention[] | undefined,
): string {
  if (!mentions?.length) return text;
  const prefix = mentions
    .map((mention) => {
      const name = mention.name.replace(/[<>]/gu, " ").trim() || mention.id;
      return `<at user_id="${mention.id}">${name}</at>`;
    })
    .join(" ");
  return `${prefix} ${text}`;
}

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
