import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";
import type { LarkProtocolClientLike } from "./user-session/protocol/client.js";
import type { LarkHistoryTransport } from "./lark-invocation-history.js";
import { personalCommandResources } from "./lark-user-command-source.js";
import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";

export function personalCommandHistoryScope(
  source: Pick<LarkIncomingMessage, "chatType" | "messageId" | "threadId" | "rootId" | "parentId">,
) {
  // Some private messages carry their own ID as a protocol placeholder.
  const pseudoTopic =
    source.chatType === 1 &&
    source.threadId === source.messageId &&
    !source.rootId &&
    !source.parentId;
  return {
    threadId: pseudoTopic ? null : source.threadId || source.rootId || null,
    rootMessageId: source.rootId || null,
    parentMessageId: source.parentId || null,
  };
}

export function validatePersonalCommandHistoryScope(
  source: LarkIncomingMessage,
  execution: Pick<LarkCommandExecution, "messageId" | "chatId" | "rootId" | "threadId">,
) {
  const scope = personalCommandHistoryScope(source);
  if (!scope.threadId && scope.parentMessageId) throw new Error("history_scope_unresolved");
  const frozen = personalCommandHistoryScope({
    chatType: source.chatType,
    messageId: execution.messageId,
    rootId: execution.rootId || "",
    threadId: execution.threadId || "",
    parentId: source.parentId,
  });
  if (
    source.messageId !== execution.messageId ||
    source.chatId !== execution.chatId ||
    scope.rootMessageId !== frozen.rootMessageId ||
    scope.threadId !== frozen.threadId
  )
    throw new Error("个人历史范围与冻结执行不匹配");
  return scope;
}

function createdAt(message: LarkIncomingMessage): number {
  return message.createTime < 1e12 ? message.createTime * 1000 : message.createTime;
}

/** Convert personal protocol messages for the shared scoped history reader. */
function apiMessage(message: LarkIncomingMessage) {
  const resources = personalCommandResources(message);
  return {
    message_id: message.messageId,
    chat_id: message.chatId,
    thread_id: message.threadId || undefined,
    root_id: message.rootId || undefined,
    create_time: String(createdAt(message)),
    msg_type: message.type === 14 ? "interactive" : "text",
    sender: { id: message.fromId, id_type: "user_id", sender_type: "user" },
    body: {
      content: JSON.stringify({
        text: message.content,
        resources: resources.map((resource) => ({
          [resource.type === "image" ? "image_key" : "file_key"]: resource.key,
          name: resource.name,
        })),
      }),
    },
    personal_message: message,
  };
}

export function createPersonalCommandHistoryTransport(
  client: LarkProtocolClientLike,
  source: LarkIncomingMessage,
  assertActive: () => void | Promise<void> = () => {},
  scope = personalCommandHistoryScope(source),
): LarkHistoryTransport {
  const cached = new Map<string, LarkIncomingMessage>([[source.messageId, source]]);
  const cutoff = createdAt(source);
  function inScope(message: LarkIncomingMessage) {
    return (
      message.chatId === source.chatId &&
      message.raw.status !== 2 &&
      !message.raw.cardStreaming &&
      createdAt(message) <= cutoff &&
      (!scope.threadId ||
        message.messageId === scope.rootMessageId ||
        message.messageId === source.messageId ||
        message.threadId === scope.threadId ||
        Boolean(scope.rootMessageId && message.rootId === scope.rootMessageId))
    );
  }
  async function getMessage(messageId: string) {
    if (!scope.threadId && scope.parentMessageId) throw new Error("history_scope_unresolved");
    await assertActive();
    let message = cached.get(messageId);
    if (!message) {
      if (!client.messagesByIds) throw new Error("message_unavailable");
      message = (await client.messagesByIds([messageId])).find(
        (item) => item.messageId === messageId,
      );
      await assertActive();
    }
    if (!message || !inScope(message)) return null;
    cached.set(messageId, message);
    return message;
  }
  async function resolvePosition(token?: string): Promise<number> {
    let position: number;
    if (token !== undefined) {
      if (!/^\d+$/u.test(token)) throw new Error("Invalid Lark history cursor");
      position = Number(token);
      if (!Number.isSafeInteger(position)) throw new Error("Invalid Lark history cursor");
    } else if (scope.threadId && source.messageId === scope.rootMessageId) {
      position = Number.MAX_SAFE_INTEGER;
    } else if (source.position > 0) {
      position = source.position;
    } else if (scope.threadId) {
      position = Number.MAX_SAFE_INTEGER;
    } else {
      const chat = (await client.lookup?.([source.chatId], []))?.chats.get(source.chatId);
      await assertActive();
      if (!chat || !chat.lastMessagePosition) throw new Error("thread_history_unavailable");
      position = chat.lastMessagePosition;
    }
    return position;
  }
  async function collectHistory(position: number, limit: number) {
    const read = scope.threadId
      ? client.threadHistory?.bind(client, source.chatId, scope.threadId)
      : client.history?.bind(client, source.chatId);
    if (!read) throw new Error("thread_history_unavailable");
    const found = new Map<string, LarkIncomingMessage>();
    let nextPosition = position;
    for (let page = 0; page < 20 && found.size < limit && nextPosition > 0; page++) {
      const messages = await read(nextPosition, limit);
      await assertActive();
      if (!messages.length) {
        nextPosition = 0;
        break;
      }
      for (const message of messages) {
        if (inScope(message) && message.messageId !== source.messageId) {
          cached.set(message.messageId, message);
          found.set(message.messageId, message);
        }
      }
      const positions = messages.map((message) => message.position).filter((value) => value > 0);
      const next = positions.length ? Math.min(...positions) - 1 : 0;
      if (next >= nextPosition) {
        nextPosition = 0;
        break;
      }
      nextPosition = next;
    }
    return { found, nextPosition };
  }
  function selectPage(
    messages: LarkIncomingMessage[],
    limit: number,
    position: number,
    nextPosition: number,
    first: boolean,
  ) {
    // Reserve a first-page slot for the root; the cursor must retain any displaced reply.
    if (messages.length > limit && first && scope.rootMessageId) {
      const root = messages.find((message) => message.messageId === scope.rootMessageId)!;
      messages.splice(messages.indexOf(root), 1);
      messages.splice(Math.max(0, limit - 1), 0, root);
    }
    const returned = messages.slice(0, limit);
    if (messages.length > limit) {
      const replies = returned.filter((message) => message.messageId !== scope.rootMessageId);
      nextPosition = replies.length
        ? Math.min(...replies.map((message) => message.position)) - 1
        : position;
    }
    return {
      items: returned.map(apiMessage),
      nextToken: nextPosition > 0 ? String(nextPosition) : null,
    };
  }
  return {
    async list(input) {
      if (!scope.threadId && scope.parentMessageId) throw new Error("history_scope_unresolved");
      await assertActive();
      if (
        input.chatId !== source.chatId ||
        input.threadId !== scope.threadId ||
        input.beforeTime !== cutoff
      )
        throw new Error("Lark history scope does not match its source");
      const position = await resolvePosition(input.token);
      const { found, nextPosition } = await collectHistory(position, input.limit);
      // Topic roots use the group's positions, so fetch the root separately on the first page.
      if (
        input.token === undefined &&
        scope.rootMessageId &&
        scope.rootMessageId !== source.messageId
      ) {
        const root = await getMessage(scope.rootMessageId);
        if (!root) throw new Error("message_unavailable");
        found.set(root.messageId, root);
      }
      const messages = [...found.values()].sort(
        (left, right) => createdAt(right) - createdAt(left),
      );
      return selectPage(messages, input.limit, position, nextPosition, input.token === undefined);
    },
    async get(messageId) {
      const message = await getMessage(messageId);
      return message ? apiMessage(message) : null;
    },
    async resource(messageId, key, type) {
      const message = await getMessage(messageId);
      if (!message || !client.downloadResource) throw new Error("attachment_unavailable");
      await assertActive();
      return client.downloadResource({ messageId, key, type });
    },
  };
}
