import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkHistoryTransport } from "./lark-invocation-history.js";
import { apiMessage } from "./lark-command-personal-history.js";

/** A self-ID can be a placeholder; only verified ordinary-group metadata removes it. */
export async function resolvePersonalAgentHistoryScope(
  client: LarkProtocolClientLike,
  source: Pick<
    LarkIncomingMessage,
    "chatId" | "chatType" | "messageId" | "threadId" | "rootId" | "parentId"
  >,
): Promise<"group" | "topic"> {
  const threadId = source.threadId || source.rootId;
  if (!threadId && !source.parentId) return "group";
  if (source.threadId !== source.messageId || source.rootId || source.parentId) return "topic";
  if (source.chatType === 1) return "group";
  if (source.chatType !== 2 || !client.lookup) return "topic";
  try {
    const chat = (await client.lookup([source.chatId], [])).chats.get(source.chatId);
    return chat?.type === 2 && chat.chatMode !== undefined && ![2, 3].includes(chat.chatMode)
      ? "group"
      : "topic";
  } catch {
    // An unavailable directory is not evidence that a topic is an ordinary group.
    return "topic";
  }
}

/** Query range is independent of the immutable source; identity checks remain the caller's. */
export function createPersonalAgentHistoryTransport(
  client: LarkProtocolClientLike,
  source: LarkIncomingMessage,
  assertActive: () => void | Promise<void> = () => {},
): LarkHistoryTransport {
  const cache = new Map<string, LarkIncomingMessage>(
    source.raw.paseoHistoryPlaceholder ? [] : [[source.messageId, source]],
  );
  const readable = (m: LarkIncomingMessage) =>
    m.chatId === source.chatId && m.raw.status !== 2 && !m.raw.cardStreaming;
  async function get(messageId: string) {
    await assertActive();
    const message =
      cache.get(messageId) ??
      (await client.messagesByIds?.([messageId]))?.find((m) => m.messageId === messageId);
    await assertActive();
    if (!message || !readable(message)) return null;
    cache.set(messageId, message);
    return message;
  }
  return {
    async list(input) {
      await assertActive();
      if (input.chatId !== source.chatId)
        throw new Error("Lark history is outside the source chat");
      let messages: LarkIncomingMessage[];
      let nextToken: string | null;
      if (input.threadId && client.threadHistoryPage) {
        const page = await client.threadHistoryPage({
          chatId: source.chatId,
          threadId: input.threadId,
          limit: input.limit,
          token: input.token,
          signal: AbortSignal.timeout(15_000),
        });
        messages = page.messages;
        nextToken = page.nextToken;
      } else if (input.threadId) {
        if (!client.threadHistory) throw new Error("thread_history_unavailable");
        const position = input.token === undefined ? Number.MAX_SAFE_INTEGER : Number(input.token);
        if (
          !Number.isSafeInteger(position) ||
          position < 0 ||
          (input.token !== undefined && !/^\d+$/u.test(input.token))
        )
          throw new Error("Invalid Lark history cursor");
        messages = await client.threadHistory(
          source.chatId,
          input.threadId,
          position,
          input.limit,
          undefined,
          true,
        );
        // Every page verifies topic ownership, including caller-supplied native cursors.
        const positions = messages.map((m) => m.position).filter((p) => p >= 0);
        const next = positions.length ? Math.min(...positions) - 1 : -1;
        if (next >= position) throw new Error("Lark history cursor did not advance");
        nextToken = next >= 0 ? String(next) : null;
      } else {
        if (!client.groupHistoryPage) throw new Error("group_history_unavailable");
        const page = await client.groupHistoryPage({
          chatId: source.chatId,
          limit: input.limit,
          token: input.token,
          signal: AbortSignal.timeout(15_000),
        });
        messages = page.messages;
        nextToken = page.nextToken;
      }
      await assertActive();
      const items = messages.filter(readable);
      for (const m of items) cache.set(m.messageId, m);
      return { items: items.map(apiMessage), nextToken };
    },
    async get(messageId) {
      const m = await get(messageId);
      return m ? apiMessage(m) : null;
    },
    async resource(messageId, key, type) {
      const m = await get(messageId);
      if (!m || !client.downloadResource) throw new Error("attachment_unavailable");
      await assertActive();
      return client.downloadResource({ messageId, key, type });
    },
  };
}
