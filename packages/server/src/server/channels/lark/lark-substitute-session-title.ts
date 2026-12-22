import { deriveLarkTopicNameFromText } from "./lark-message-format.js";

const FALLBACK_TITLE = "飞书替身";

export interface LarkSubstituteSessionTitleInput {
  messageText?: string | null;
  topicName?: string | null;
  chatName?: string | null;
  senderName?: string | null;
  modeName?: string | null;
  triggerPrefix?: string | null;
}

function trimmed(value: string | null | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 替身会话标题优先取飞书原始消息的首句，避免同一模式下所有会话都显示模式名或群名。
 * 消息没有可用正文时依次回退到话题/群名、发送者和模式名。
 */
export function larkSubstituteSessionTitle(input: LarkSubstituteSessionTitleInput): string {
  let messageText = trimmed(input.messageText);
  const triggerPrefix = trimmed(input.triggerPrefix);
  if (triggerPrefix && messageText.startsWith(triggerPrefix)) {
    messageText = messageText.slice(triggerPrefix.length).trim();
  }
  const fromMessage = deriveLarkTopicNameFromText(messageText);
  if (fromMessage) return fromMessage;
  for (const candidate of [input.topicName, input.chatName, input.senderName, input.modeName]) {
    const value = trimmed(candidate);
    if (value) return value;
  }
  return FALLBACK_TITLE;
}
