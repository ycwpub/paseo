import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";

interface PersonalBotReplyTopicInput {
  client: Pick<LarkProtocolClientLike, "messagesByIds">;
  adapter: Pick<LarkChannelClientAdapter, "listChatMessages">;
  config: StoredLarkChannelConfig;
  source: {
    chatId: string;
    messageId: string;
    threadId: string | null;
    rootMessageId: string | null;
  };
  chatId: string;
  assertCurrent: () => void;
}

function integer(value: unknown): number | null {
  if (typeof value !== "number" && !(typeof value === "string" && /^\d+$/u.test(value)))
    return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
}

function seconds(value: unknown): number | null {
  const time = integer(value);
  return time && time > 0 ? Math.floor(time >= 1e12 ? time / 1000 : time) : null;
}

/** Native and OpenAPI IDs differ; a confirmed group, position and second identify the same root. */
export async function resolvePersonalBotReplyTopic(
  input: PersonalBotReplyTopicInput,
): Promise<string | undefined> {
  const { source, client, adapter, assertCurrent } = input;
  assertCurrent();
  // A root alone can be a quote in the main chat; only a separate thread proves a topic.
  if (!source.threadId || source.threadId === source.messageId) return undefined;
  const rootId = source.rootMessageId || source.threadId;
  if (!/^\d+$/u.test(rootId) || !input.chatId.startsWith("oc_"))
    throw new Error("原话题缺少有效消息或会话 ID");
  if (!client.messagesByIds || !adapter.listChatMessages)
    throw new Error("当前连接不支持确认原话题的机器人消息 ID");
  const roots = (await client.messagesByIds([rootId])).filter(
    (message) => message.messageId === rootId && message.chatId === source.chatId,
  );
  assertCurrent();
  if (roots.length !== 1) throw new Error("无法确认原话题根消息所属群");
  const root = roots[0]!;
  const position = integer(root.position);
  const time = seconds(root.createTime);
  if (position === null || time === null) throw new Error("原话题根消息缺少有效位置或时间");
  const candidates = await adapter.listChatMessages(input.config, input.chatId, {
    startTime: time - 1,
    endTime: time + 2,
    pageSize: 100,
  });
  assertCurrent();
  // The adapter returns at most pageSize entries; a full page may hide another matching root.
  if (candidates.length >= 100) throw new Error("原话题消息查询结果可能不完整");
  const matches = candidates.filter((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) return false;
    const message = value as Record<string, unknown>;
    return (
      typeof message.message_id === "string" &&
      /^om_\w+$/u.test(message.message_id) &&
      message.chat_id === input.chatId &&
      message.deleted !== true &&
      integer(message.message_position) === position &&
      seconds(message.create_time) === time
    );
  });
  if (matches.length !== 1) throw new Error("无法唯一确认原话题的机器人消息 ID");
  return (matches[0] as { message_id: string }).message_id;
}
