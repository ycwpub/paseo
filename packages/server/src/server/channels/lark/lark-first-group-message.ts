import {
  readLarkChatHistoryWithIdentityFallback,
  type LarkChatHistoryReaderInput,
} from "./lark-chat-history-reader.js";
import { normalizeLarkApiMessage, type NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { personalTaskEvent } from "./lark-task-identity-adapter.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";

function firstContentText(messages: NormalizedLarkMessageEvent[]): string | null {
  for (const message of messages) {
    if (!message.messageType || !["text", "post", "interactive"].includes(message.messageType))
      continue;
    if (
      message.rawMessage?.deleted === true ||
      message.rawMessage?.status === 2 ||
      message.rawMessage?.cardStreaming === true
    )
      continue;
    const text = message.text.trim();
    if (text && text !== `[${message.messageType}]`) return text;
  }
  return null;
}

export async function readFirstBotGroupMessageText(
  input: LarkChatHistoryReaderInput,
): Promise<string | null> {
  // The adapter's limit spans API pages. Grow the ascending prefix only when it
  // contains no readable content, without fetching an entire active group.
  for (let pageSize = 100; ; pageSize *= 2) {
    const messages = await readLarkChatHistoryWithIdentityFallback({
      ...input,
      options: { pageSize, sortType: "ByCreateTimeAsc" },
    });
    const events = messages.flatMap((message) => {
      const event = normalizeLarkApiMessage(message, input.chatId);
      return event ? [event] : [];
    });
    const text = firstContentText(events);
    if (text || messages.length < pageSize) return text;
  }
}

export async function readFirstPersonalGroupMessageText(
  client: Pick<LarkProtocolClientLike, "history" | "lookup">,
  chatId: string,
): Promise<string | null> {
  if (!client.history || !client.lookup) throw new Error("个人连接不支持读取群首条消息");
  const chat = (await client.lookup([chatId], [])).chats.get(chatId);
  if (!chat) throw new Error("群首条消息读取失败：会话详情未读取成功");
  const last = chat.lastMessagePosition;
  for (let start = 1; start <= last; start += 100) {
    const end = Math.min(start + 99, last);
    const messages = await client.history(chatId, end, end - start + 1);
    const readable = messages
      .filter((message) => message.chatId === chatId && [2, 4, 14].includes(message.type))
      .sort((left, right) => left.position - right.position)
      .map((message) => personalTaskEvent(message));
    const text = firstContentText(readable);
    if (text) return text;
  }
  return null;
}
