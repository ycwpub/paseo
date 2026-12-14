import type { LarkUserMode, LarkUserTask } from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkProtocolClientLike } from "./protocol/client.js";

type ReplyTarget = Pick<
  Parameters<LarkProtocolClientLike["sendText"]>[0],
  "rootId" | "quote" | "threadChat"
>;

function replyTarget(
  mode: Pick<LarkUserMode, "replyMode">,
  message: Pick<
    LarkUserTask["message"],
    "messageId" | "chatId" | "chatType" | "rootId" | "threadId" | "raw"
  >,
  topicGroup: boolean,
): ReplyTarget {
  // Main-chat quotes carry rootId too; an independent threadId identifies a thread reply.
  const sourceInTopic =
    topicGroup || Boolean(message.threadId && message.threadId !== message.messageId);
  const thread = sourceInTopic || mode.replyMode === "thread";
  const quote = !thread && mode.replyMode === "quote";
  if (!quote && !thread) return {};
  const rootId = sourceInTopic
    ? message.rootId || message.threadId || message.messageId
    : message.messageId;
  // threadChat selects a topic-group protocol, not an ordinary group's thread reply.
  return { rootId, quote, threadChat: thread && topicGroup };
}

export async function resolvePersonalReplyTarget(
  mode: Pick<LarkUserMode, "replyMode">,
  message: Pick<
    LarkUserTask["message"],
    "messageId" | "chatId" | "chatType" | "rootId" | "threadId" | "raw"
  >,
  client: LarkProtocolClientLike,
): Promise<ReplyTarget> {
  const chat =
    message.chatType === "group"
      ? (await client.lookup?.([message.chatId], []))?.chats.get(message.chatId)
      : undefined;
  const topicGroup =
    chat?.type === 3 || [2, 3].includes(chat?.chatMode ?? 0) || message.raw.chatType === 3;
  return replyTarget(mode, message, topicGroup);
}
