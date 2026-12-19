import type {
  LarkWorkbenchAction,
  LarkWorkbenchFilter,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
  LarkWorkbenchProfile,
  LarkWorkbenchConversation,
} from "@getpaseo/protocol/channel/lark/workbench-types";

export type WorkbenchView = LarkWorkbenchFilter | "history" | "board";
export type WorkbenchMessageQuery = Pick<
  Extract<LarkWorkbenchAction, { op: "messages" }>,
  "filter" | "completed" | "search"
> & { summarized?: boolean };

export const navigationItems = [
  { id: "all", label: "全部事项" },
  { id: "board", label: "事项看板" },
  { id: "history", label: "历史事项" },
  { id: "private", label: "私聊事项" },
  { id: "mention", label: "@群聊事项" },
  { id: "meeting", label: "会议事项" },
  { id: "bot_private", label: "机器人私聊消息" },
  { id: "watched_group", label: "关注群聊消息" },
  { id: "watched_user", label: "关注用户的私聊和群聊消息" },
  { id: "messages", label: "全部消息" },
] as const;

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
