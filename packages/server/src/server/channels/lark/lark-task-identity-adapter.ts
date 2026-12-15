import type {
  LarkTaskDirectoryBinding,
  LarkTaskIdentity,
  LarkTaskReplyChatBinding,
} from "@getpaseo/protocol/channel/lark/task-identity";
import {
  larkTaskIdentityKey,
  resolveLarkTaskIdentities,
} from "@getpaseo/protocol/channel/lark/task-identity";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { LarkRuleTreeConfig } from "@getpaseo/protocol/channel/lark/rule-tree";
import type { NormalizedLarkMention, NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { personalSenderType } from "./user-session/personal-sender.js";

export interface TaskIdentityConfig extends LarkRuleTreeConfig {
  botId: string;
  readIdentity?: LarkTaskIdentity;
  replyIdentity?: LarkTaskIdentity;
  identityBindings?: LarkTaskDirectoryBinding[];
  listenChats?: string[];
  replyChatBindings?: LarkTaskReplyChatBinding[];
}
export function resolveTaskReplyChat(config: TaskIdentityConfig, sourceChatId: string): string {
  const { read, reply } = resolveLarkTaskIdentities(config);
  const bindings = taskAuthorityConfig(config).replyChatBindings ?? [];
  const matches = bindings.filter(
    (binding) =>
      binding.sourceChatId === sourceChatId &&
      (!binding.readIdentity ||
        larkTaskIdentityKey(binding.readIdentity) === larkTaskIdentityKey(read)) &&
      (!binding.replyIdentity ||
        larkTaskIdentityKey(binding.replyIdentity) === larkTaskIdentityKey(reply)),
  );
  if (new Set(matches.map((binding) => binding.destinationChatId)).size > 1)
    throw new Error("回复会话映射存在冲突");
  const destination = matches[0]?.destinationChatId;
  if (!destination && larkTaskIdentityKey(read) !== larkTaskIdentityKey(reply))
    throw new Error("跨身份回复必须配置源会话与目标会话映射");
  const chatId = destination ?? sourceChatId;
  if (reply.type === "bot" && /^\d+$/u.test(chatId))
    throw new Error("个人会话数字 ID 不能作为机器人会话 open_id");
  if (reply.type === "user" && !/^\d+$/u.test(chatId))
    throw new Error("个人回复必须使用该账号的数字会话 ID");
  return chatId;
}
export function taskAuthorityConfig<T extends TaskIdentityConfig>(config: T): T {
  const { read } = resolveLarkTaskIdentities(config);
  const binding = config.identityBindings?.find(
    (entry) => larkTaskIdentityKey(entry.identity) === larkTaskIdentityKey(read),
  );
  if (!binding) return config;
  const { identity: _identity, ...settings } = binding;
  return { ...settings, ...config };
}

export function personalMentions(atUserIds: readonly string[]): NormalizedLarkMention[] {
  // 个人协议只给数字 user_id；替身触发判断比较 openId，所以两者都填同一个值。
  return atUserIds.map((id) => ({
    key: id,
    openId: id,
    userId: id,
    appId: null,
    idType: "user_id",
    name: id,
  }));
}
export function personalTaskEvent(
  message: LarkIncomingMessage,
  chatName = "",
  senderName = "",
): NormalizedLarkMessageEvent {
  return {
    eventId: message.messageId,
    messageId: message.messageId,
    chatId: message.chatId,
    chatType: message.chatType === 1 ? "p2p" : "group",
    messageType: message.type === 14 ? "interactive" : "text",
    openId: message.fromId,
    senderType: personalSenderType(message.raw),
    unionId: null,
    displayName: senderName || message.fromId,
    topicName: chatName,
    text: message.content,
    mentions: personalMentions(message.atUserIds),
    threadId: message.threadId || null,
    rootMessageId: message.rootId || null,
    parentMessageId: message.parentId || null,
    createTime: message.createTime < 1e12 ? message.createTime * 1000 : message.createTime,
    rawMessage: {
      ...message.raw,
      position: message.position,
      atUserIds: message.atUserIds,
      atMe: message.atMe,
      chatType: message.chatType,
      cid: message.cid,
    },
  };
}

type PersonalHistoryClient = Pick<
  LarkProtocolClientLike,
  "history" | "threadHistory" | "recentHistory" | "lookup"
>;
interface HistoryWindow {
  start: Date;
  end: Date;
}
interface HistoryOptions {
  threadId?: string | null;
  limit?: number;
  beforePosition?: number;
  signal?: AbortSignal;
  all?: boolean;
}

function addPersonalHistory(
  found: Map<string, NormalizedLarkMessageEvent>,
  messages: LarkIncomingMessage[],
  chatId: string,
  window: HistoryWindow,
): void {
  for (const message of messages) {
    const event = personalTaskEvent(message);
    if (
      event.chatId === chatId &&
      message.raw.status !== 2 &&
      event.createTime! >= window.start.getTime() &&
      event.createTime! <= window.end.getTime()
    )
      found.set(event.messageId, event);
  }
}

async function initialHistoryCursor(
  client: PersonalHistoryClient,
  chatId: string,
  options: HistoryOptions,
): Promise<number> {
  if (options.beforePosition !== undefined) return options.beforePosition;
  if (options.threadId) return Number.MAX_SAFE_INTEGER;
  const chat = (await client.lookup?.([chatId], [], options.signal))?.chats.get(chatId);
  return chat?.lastMessagePosition ?? Number.MAX_SAFE_INTEGER;
}

async function collectPersonalHistoryPages(
  read: (before: number, limit: number) => Promise<LarkIncomingMessage[]>,
  chatId: string,
  window: HistoryWindow,
  initialCursor: number,
  limit: number,
): Promise<Map<string, NormalizedLarkMessageEvent>> {
  const found = new Map<string, NormalizedLarkMessageEvent>();
  let before = initialCursor;
  for (let page = 0; page < 20 && found.size < limit; page++) {
    const messages = await read(before, Math.min(50, limit));
    if (!messages.length) break;
    addPersonalHistory(found, messages, chatId, window);
    const next = Math.min(...messages.map((message) => message.position));
    if (
      next <= 0 ||
      next >= before ||
      messages.every((message) => personalTaskEvent(message).createTime! < window.start.getTime())
    )
      break;
    before = next - 1;
  }
  return found;
}

export async function readPersonalTaskHistory(
  client: PersonalHistoryClient,
  chatId: string,
  window: HistoryWindow,
  options: HistoryOptions = {},
): Promise<NormalizedLarkMessageEvent[]> {
  options.signal?.throwIfAborted();
  if (!/^\d+$/u.test(chatId)) throw new Error("个人历史必须使用数字会话 ID");
  const limit = Math.max(1, Math.min(options.limit ?? 500, 1000));
  if (!options.threadId && options.beforePosition === undefined && client.recentHistory) {
    const messages = await client.recentHistory(chatId, window.start.getTime(), options.signal);
    options.signal?.throwIfAborted();
    const found = new Map<string, NormalizedLarkMessageEvent>();
    addPersonalHistory(found, messages, chatId, window);
    const events = [...found.values()].sort((a, b) => a.createTime! - b.createTime!);
    return options.all ? events : events.slice(-limit);
  }
  const read = options.threadId
    ? client.threadHistory?.bind(client, chatId, options.threadId)
    : client.history?.bind(client, chatId);
  if (!read) throw new Error("个人连接不支持所选会话历史读取");
  const cursor = await initialHistoryCursor(client, chatId, options);
  const found = await collectPersonalHistoryPages(
    (before, count) => {
      options.signal?.throwIfAborted();
      return read(before, count, options.signal);
    },
    chatId,
    window,
    cursor,
    limit,
  );
  options.signal?.throwIfAborted();
  return [...found.values()].sort((a, b) => a.createTime! - b.createTime!).slice(-limit);
}
