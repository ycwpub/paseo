import { LarkUserError } from "../user-session/errors.js";
import type {
  LarkProtocolClientLike,
  LarkProtocolLookup,
} from "../user-session/protocol/client.js";
import { encodePutMessageRequest } from "../user-session/protocol/proto.js";
import { resolvePersonalReplyTarget } from "../user-session/reply-target.js";
import type { LarkUserIdentityService } from "../user-session/service.js";
import type { PersonalSendInput } from "./schemas.js";
import type { PersonalToolHost } from "./service.js";

interface MentionVerification {
  client: LarkProtocolClientLike;
  userIds: string[];
  chatters: LarkProtocolLookup["chatters"];
  recheck(): void;
}

async function verifyMentionUsers({ client, userIds, chatters, recheck }: MentionVerification) {
  const unresolved: string[] = [];
  for (const userId of userIds) {
    const user = chatters.get(userId);
    if (user?.id === userId && user.type !== undefined && user.type !== 1)
      throw new LarkUserError("Personal mention target is not a user.");
    if (user?.id !== userId || user.type !== 1) unresolved.push(userId);
  }
  if (!unresolved.length) return;
  if (!client.resolveUsers)
    throw new LarkUserError("Personal connection cannot verify mention users.");
  const users = await client.resolveUsers(unresolved);
  recheck();
  if (unresolved.some((userId) => !users.some((user) => user.id === userId && user.type === 1)))
    throw new LarkUserError("Personal mention user unavailable or unconfirmed.");
}

export function createPersonalToolHost(
  identity: Pick<LarkUserIdentityService, "runtime" | "store">,
): PersonalToolHost {
  const { runtime, store } = identity;
  function recheck(accountId: string, version: number, client: LarkProtocolClientLike) {
    if (runtime.requireConnection(accountId, version).client !== client)
      throw new LarkUserError("Personal account connection changed; query the account again.");
  }
  return {
    async accounts() {
      return store.snapshot().accounts.map(({ id, name, version, state }) => {
        let connected = false;
        try {
          runtime.requireConnection(id, version);
          connected = true;
        } catch {
          // Availability comes from the existing runtime, not the persisted state label.
        }
        return { id, name, version, state, connected };
      });
    },
    async chats(accountId, version, query) {
      const { client } = runtime.requireConnection(accountId, version);
      const result = await runtime.chats(accountId, query === undefined ? {} : { query });
      recheck(accountId, version, client);
      return { accountId, accountVersion: version, chats: result };
    },
    async contacts(accountId, version, queries) {
      const { client } = runtime.requireConnection(accountId, version);
      const result = await runtime.searchUsers(accountId, queries);
      recheck(accountId, version, client);
      return { accountId, accountVersion: version, contacts: result };
    },
    async prepare(input: PersonalSendInput) {
      const { accountId, accountVersion, chatId, text, messageId } = input;
      const mentions = input.mentions?.map((mention) => ({ ...mention }));
      const userIds = [...new Set(mentions?.map((mention) => mention.userId) ?? [])];
      const { client } = runtime.requireConnection(accountId, accountVersion);
      const assertCurrent = () => recheck(accountId, accountVersion, client);
      if (!client.lookup) throw new LarkUserError("Personal connection cannot verify chats.");
      const directory = await client.lookup([chatId], userIds);
      assertCurrent();
      const chat = directory.chats.get(chatId);
      if (!chat || chat.id !== chatId) throw new LarkUserError("Personal chat unavailable.");
      const topicGroup = chat.type === 3 || [2, 3].includes(chat.chatMode);
      await verifyMentionUsers({
        client,
        userIds,
        chatters: directory.chatters,
        recheck: assertCurrent,
      });
      assertCurrent();
      let target: Awaited<ReturnType<typeof resolvePersonalReplyTarget>> = {};
      if (messageId !== undefined) {
        if (!client.messagesByIds)
          throw new LarkUserError("Personal connection cannot verify reply sources.");
        const messages = await client.messagesByIds([messageId]);
        assertCurrent();
        const sources = messages.filter(
          (message) => message.messageId === messageId && message.chatId === chatId,
        );
        const source = sources[0];
        if (
          sources.length !== 1 ||
          !source ||
          source.raw.status === 2 ||
          source.raw.deleted === true
        )
          throw new LarkUserError("Personal reply source unavailable or deleted.");
        target = await resolvePersonalReplyTarget(
          { replyMode: "quote" },
          {
            messageId: source.messageId,
            chatId: source.chatId,
            chatType: chat.type === 1 ? "private" : "group",
            rootId: source.rootId,
            threadId: source.threadId,
            raw: { ...source.raw, chatType: topicGroup ? 3 : source.chatType },
          },
          client,
        );
        assertCurrent();
      } else if (topicGroup) {
        // threadChat has no wire effect without a root; a plain send cannot choose a topic.
        throw new LarkUserError("Personal topic-group sends require a source message; use reply.");
      }
      // Preflight only; the actual protocol request ID is supplied at delivery.
      encodePutMessageRequest({ chatId, text, mentions, requestId: "1", ...target });
      return {
        recheck: assertCurrent,
        async deliver(requestId) {
          assertCurrent();
          return client.sendText({
            chatId,
            text,
            requestId,
            ...target,
            ...(mentions ? { mentions } : {}),
          });
        },
      };
    },
  };
}
