import type {
  LarkWorkbenchAction,
  LarkWorkbenchConfig,
  LarkWorkbenchContact,
  LarkWorkbenchFilter,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
  LarkWorkbenchProfile,
  LarkWorkbenchConversation,
} from "@getpaseo/protocol/channel/lark/workbench-types";

export type WorkbenchView = LarkWorkbenchFilter | "history" | "board" | "contacts" | "assistant";
export type WorkbenchMessageQuery = Pick<
  Extract<LarkWorkbenchAction, { op: "messages" }>,
  "filter" | "completed" | "search"
> & { summarized?: boolean };

export const navigationItems = [
  { id: "all", label: "全部事项" },
  { id: "assistant", label: "AI 助理" },
  { id: "board", label: "事项看板" },
  { id: "contacts", label: "联系人" },
  { id: "history", label: "历史事项" },
  { id: "private", label: "私聊事项" },
  { id: "mention", label: "@群聊事项" },
  { id: "meeting", label: "会议事项" },
  { id: "bot_private", label: "机器人私聊消息" },
  { id: "watched_group", label: "关注群聊消息" },
  { id: "watched_user", label: "关注用户的私聊和群聊消息" },
  { id: "messages", label: "全部消息" },
] as const;

export type WorkbenchContactRelation = "followed" | "contact" | "blocked";

export function contactRelationOf(contact: LarkWorkbenchContact): WorkbenchContactRelation {
  if (contact.blocked) return "blocked";
  return contact.followed ? "followed" : "contact";
}

export type ContactRelationAction = "add" | "remove" | "follow" | "unfollow" | "block" | "unblock";

function withId(list: readonly string[] | undefined, id: string): string[] {
  return [...new Set([...(list ?? []), id])];
}
function withoutId(list: readonly string[] | undefined, id: string): string[] {
  return (list ?? []).filter((value) => value !== id);
}

export function contactConfigPatch(
  contact: LarkWorkbenchContact,
  config: LarkWorkbenchConfig,
  action: ContactRelationAction,
): Partial<Omit<LarkWorkbenchConfig, "accountId">> {
  if (contact.kind === "group") {
    const id = contact.chatId ?? contact.id;
    if (action === "add") return { contactChatIds: withId(config.contactChatIds, id) };
    if (action === "remove")
      return {
        contactChatIds: withoutId(config.contactChatIds, id),
        watchedChatIds: withoutId(config.watchedChatIds, id),
        excludedWatchedChatIds: withoutId(config.excludedWatchedChatIds, id),
        blockedChatIds: withoutId(config.blockedChatIds, id),
      };
    if (action === "follow")
      return {
        watchedChatIds: withId(config.watchedChatIds, id),
        excludedWatchedChatIds: withoutId(config.excludedWatchedChatIds, id),
        blockedChatIds: withoutId(config.blockedChatIds, id),
      };
    if (action === "unfollow")
      return {
        watchedChatIds: withoutId(config.watchedChatIds, id),
        excludedWatchedChatIds: withId(config.excludedWatchedChatIds, id),
      };
    if (action === "block")
      return {
        watchedChatIds: withoutId(config.watchedChatIds, id),
        excludedWatchedChatIds: withId(config.excludedWatchedChatIds, id),
        blockedChatIds: withId(config.blockedChatIds, id),
      };
    return { blockedChatIds: withoutId(config.blockedChatIds, id) };
  }
  if (contact.kind === "bot") {
    const id = contact.id;
    if (action === "add") return { contactBotIds: withId(config.contactBotIds, id) };
    if (action === "remove")
      return {
        contactBotIds: withoutId(config.contactBotIds, id),
        watchedBotIds: withoutId(config.watchedBotIds, id),
        watchedUserIds: withoutId(config.watchedUserIds, id),
        blockedBotIds: withoutId(config.blockedBotIds, id),
      };
    if (action === "follow")
      return {
        watchedBotIds: withId(config.watchedBotIds, id),
        blockedBotIds: withoutId(config.blockedBotIds, id),
      };
    if (action === "unfollow")
      return {
        watchedBotIds: withoutId(config.watchedBotIds, id),
        watchedUserIds: withoutId(config.watchedUserIds, id),
      };
    if (action === "block")
      return {
        watchedBotIds: withoutId(config.watchedBotIds, id),
        watchedUserIds: withoutId(config.watchedUserIds, id),
        blockedBotIds: withId(config.blockedBotIds, id),
      };
    return { blockedBotIds: withoutId(config.blockedBotIds, id) };
  }
  if (action === "add") return { contactUserIds: withId(config.contactUserIds, contact.id) };
  if (action === "remove")
    return {
      contactUserIds: withoutId(config.contactUserIds, contact.id),
      watchedUserIds: withoutId(config.watchedUserIds, contact.id),
    };
  if (action === "follow") return { watchedUserIds: withId(config.watchedUserIds, contact.id) };
  return { watchedUserIds: withoutId(config.watchedUserIds, contact.id) };
}

export function draftKey(
  serverId: string,
  accountId: string,
  chatId: string,
  threadId: string | undefined,
  kind: "lark" | "ai",
): string {
  return `lark-workbench-draft:${JSON.stringify([serverId, accountId, chatId, threadId ?? "", kind])}`;
}

export function mergeWorkbenchMessages(
  previous: readonly LarkWorkbenchMessage[],
  incoming: readonly LarkWorkbenchMessage[],
): LarkWorkbenchMessage[] {
  const messages = new Map<string, LarkWorkbenchMessage>();
  for (const message of [...previous, ...incoming]) {
    messages.set(JSON.stringify([message.accountId, message.id]), message);
  }
  return [...messages.values()].sort((a, b) => b.createTime - a.createTime);
}

export function mergeWorkbenchMatters(
  previous: readonly LarkWorkbenchMatter[],
  incoming: readonly LarkWorkbenchMatter[],
): LarkWorkbenchMatter[] {
  const matters = new Map<string, LarkWorkbenchMatter>();
  for (const matter of [...previous, ...incoming]) {
    matters.set(JSON.stringify([matter.accountId, matter.id]), matter);
  }
  return [...matters.values()].sort((a, b) => b.lastMessageAt - a.lastMessageAt);
}

export function filterWorkbenchMatters(
  matters: readonly LarkWorkbenchMatter[],
  scope: {
    accountId: string;
    chatId?: string;
    senderId?: string;
  },
): LarkWorkbenchMatter[] {
  return matters.filter((matter) => {
    if (matter.accountId !== scope.accountId) return false;
    if (scope.chatId && matter.chatId !== scope.chatId) return false;
    if (scope.senderId && !matter.senderIds.includes(scope.senderId)) return false;
    return true;
  });
}

export function filterWorkbenchMessages(
  messages: readonly LarkWorkbenchMessage[],
  scope: {
    accountId: string;
    chatId?: string;
    senderId?: string;
    search?: string;
    profiles?: readonly LarkWorkbenchProfile[];
    conversations?: readonly LarkWorkbenchConversation[];
  },
): LarkWorkbenchMessage[] {
  const search = scope.search?.trim().toLocaleLowerCase();
  return messages.filter((message) => {
    const chat = scope.conversations?.find(
      (c) => c.accountId === scope.accountId && c.chatId === message.chatId,
    );
    const name = (userId?: string) =>
      scope.profiles?.find((p) => p.accountId === scope.accountId && p.userId === userId)?.name;
    return (
      message.accountId === scope.accountId &&
      (!scope.chatId || message.chatId === scope.chatId) &&
      (!scope.senderId || message.senderId === scope.senderId) &&
      (!search ||
        [
          message.content,
          message.senderName,
          message.chatName,
          message.meeting?.title,
          name(message.senderId),
          chat?.name,
          chat?.chatType === "private" ? name(chat.counterpartId) : undefined,
        ].some((text) => text?.toLocaleLowerCase().includes(search)))
    );
  });
}
