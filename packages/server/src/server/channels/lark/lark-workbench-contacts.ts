import type {
  LarkWorkbenchConfig,
  LarkWorkbenchContact,
  LarkWorkbenchContactKind,
  LarkWorkbenchConversation,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";

export interface WorkbenchProfileSummary {
  userId: string;
  name?: string;
  avatarUrl?: string;
  chatterType?: number;
}

export interface WorkbenchContactsInput {
  accountId: string;
  selfUserId?: string;
  config: LarkWorkbenchConfig;
  conversations: readonly LarkWorkbenchConversation[];
  profiles: readonly WorkbenchProfileSummary[];
}

type GroupConversationFacts = Pick<
  LarkWorkbenchConversation,
  "chatId" | "membersComplete" | "memberCount" | "memberIds"
>;

export function isWatchedWorkbenchGroup(
  config: LarkWorkbenchConfig,
  chatId: string,
  conversation?: GroupConversationFacts,
): boolean {
  if (!chatId) return false;
  if (config.blockedChatIds?.includes(chatId)) return false;
  if (config.excludedWatchedChatIds?.includes(chatId)) return false;
  if (config.watchedChatIds?.includes(chatId)) return true;
  const rule = config.watchedGroupRule;
  if (!rule || !conversation) return false;
  if (conversation.membersComplete !== true || conversation.memberIds === undefined) return false;
  if (conversation.memberCount === undefined) return false;
  if (!rule.userIds.some((id) => conversation.memberIds!.includes(id))) return false;
  return rule.maxMemberCount === null || conversation.memberCount < rule.maxMemberCount;
}

function followedUserIds(config: LarkWorkbenchConfig, kind: LarkWorkbenchContactKind): string[] {
  if (kind === "person") return config.watchedUserIds ?? [];
  if (kind === "bot") return [...(config.watchedBotIds ?? []), ...(config.watchedUserIds ?? [])];
  return [];
}

export function isBlockedWorkbenchMessage(
  config: LarkWorkbenchConfig,
  conversationsByChatId: ReadonlyMap<string, LarkWorkbenchConversation>,
  message: Pick<LarkWorkbenchMessage, "chatId" | "chatType" | "senderId">,
): boolean {
  if (config.blockedChatIds?.includes(message.chatId)) return true;
  if (config.blockedBotIds?.includes(message.senderId)) return true;
  const chat = conversationsByChatId.get(message.chatId);
  return Boolean(
    message.chatType === "private" &&
    chat?.counterpartId &&
    config.blockedBotIds?.includes(chat.counterpartId),
  );
}

export function isBlockedWorkbenchMatter(
  config: LarkWorkbenchConfig,
  conversationsByChatId: ReadonlyMap<string, LarkWorkbenchConversation>,
  matter: Pick<LarkWorkbenchMatter, "chatId" | "chatType" | "senderIds">,
): boolean {
  if (config.blockedChatIds?.includes(matter.chatId)) return true;
  const blocked = config.blockedBotIds;
  if (!blocked?.length) return false;
  if (matter.senderIds.length > 0 && matter.senderIds.every((id) => blocked.includes(id)))
    return true;
  if (matter.chatType !== "private") return false;
  const chat = conversationsByChatId.get(matter.chatId);
  if (chat?.counterpartId && blocked.includes(chat.counterpartId)) return true;
  return matter.senderIds.some((id) => blocked.includes(id));
}

export function isFollowedWorkbenchMessage(
  config: LarkWorkbenchConfig,
  conversationsByChatId: ReadonlyMap<string, LarkWorkbenchConversation>,
  message: Pick<LarkWorkbenchMessage, "chatId" | "chatType" | "senderId" | "outbound">,
): boolean {
  if (message.outbound) return false;
  if (message.chatType === "group")
    return isWatchedWorkbenchGroup(
      config,
      message.chatId,
      conversationsByChatId.get(message.chatId),
    );
  if (config.blockedChatIds?.includes(message.chatId)) return false;
  const chat = conversationsByChatId.get(message.chatId);
  const followed = new Set([
    ...followedUserIds(config, "person"),
    ...followedUserIds(config, "bot"),
  ]);
  for (const id of config.blockedBotIds ?? []) followed.delete(id);
  if (followed.has(message.senderId)) return true;
  return Boolean(chat?.counterpartId && followed.has(chat.counterpartId));
}

export function isFollowedWorkbenchMatter(
  config: LarkWorkbenchConfig,
  conversationsByChatId: ReadonlyMap<string, LarkWorkbenchConversation>,
  matter: Pick<LarkWorkbenchMatter, "chatId" | "chatType" | "senderIds">,
): boolean {
  if (matter.chatType === "group")
    return isWatchedWorkbenchGroup(config, matter.chatId, conversationsByChatId.get(matter.chatId));
  if (config.blockedChatIds?.includes(matter.chatId)) return false;
  const chat = conversationsByChatId.get(matter.chatId);
  const followed = new Set([
    ...followedUserIds(config, "person"),
    ...followedUserIds(config, "bot"),
  ]);
  for (const id of config.blockedBotIds ?? []) followed.delete(id);
  if (chat?.counterpartId && followed.has(chat.counterpartId)) return true;
  return matter.senderIds.some((id) => followed.has(id));
}

export function buildWorkbenchContacts(input: WorkbenchContactsInput): LarkWorkbenchContact[] {
  const { accountId, selfUserId, config, conversations, profiles } = input;
  const profileById = new Map<string, WorkbenchProfileSummary>();
  for (const profile of profiles) if (profile.userId) profileById.set(profile.userId, profile);
  const conversationsByChat = new Map(
    conversations
      .filter((entry) => entry.accountId === accountId)
      .map((entry) => [entry.chatId, entry]),
  );
  const contacts = new Map<string, LarkWorkbenchContact>();
  const add = (contact: LarkWorkbenchContact) => {
    const key = `${contact.kind}:${contact.id}`;
    const existing = contacts.get(key);
    if (!existing) {
      contacts.set(key, contact);
      return;
    }
    const existingHasName = Boolean(existing.name.trim()) && existing.name !== existing.id;
    contacts.set(key, {
      ...contact,
      name: existingHasName ? existing.name : contact.name,
      avatarUrl: existing.avatarUrl || contact.avatarUrl,
      chatId: existing.chatId || contact.chatId,
      followed: existing.followed || contact.followed,
      blocked: existing.blocked || contact.blocked,
    });
  };
  const isBotProfile = (userId: string) =>
    profileById.get(userId)?.chatterType === 2 ||
    config.watchedBotIds?.includes(userId) === true ||
    config.blockedBotIds?.includes(userId) === true;
  const addGroup = (chatId: string) => {
    const conversation = conversationsByChat.get(chatId);
    const blocked = config.blockedChatIds?.includes(chatId) === true;
    const followed = !blocked && isWatchedWorkbenchGroup(config, chatId, conversation);
    const name = conversation?.name?.trim();
    add({
      accountId,
      kind: "group",
      id: chatId,
      name: name && name !== chatId ? name : chatId,
      avatarUrl: conversation?.avatarUrl,
      chatId,
      followed,
      blocked,
    });
  };
  const addUser = (userId: string, kindHint?: "person" | "bot") => {
    if (!userId || userId === selfUserId) return;
    const kind: LarkWorkbenchContactKind = kindHint ?? (isBotProfile(userId) ? "bot" : "person");
    const profile = profileById.get(userId);
    const blocked = kind === "bot" && config.blockedBotIds?.includes(userId) === true;
    const followed = !blocked && followedUserIds(config, kind).includes(userId);
    const privateChat = [...conversationsByChat.values()].find(
      (entry) =>
        entry.accountId === accountId &&
        entry.chatType === "private" &&
        entry.counterpartId === userId,
    );
    const fallbackName =
      privateChat?.name?.trim() && privateChat.name !== privateChat.chatId
        ? privateChat.name.trim()
        : userId;
    add({
      accountId,
      kind,
      id: userId,
      name: profile?.name?.trim() || fallbackName,
      avatarUrl: profile?.avatarUrl || privateChat?.avatarUrl,
      chatId: privateChat?.chatId,
      followed,
      blocked,
    });
  };

  for (const conversation of conversationsByChat.values()) {
    if (conversation.chatType === "group") {
      addGroup(conversation.chatId);
      continue;
    }
    if (conversation.counterpartId) addUser(conversation.counterpartId);
  }
  for (const chatId of config.watchedChatIds ?? []) addGroup(chatId);
  for (const chatId of config.blockedChatIds ?? []) addGroup(chatId);
  for (const userId of config.watchedUserIds ?? []) addUser(userId);
  for (const userId of config.watchedBotIds ?? []) addUser(userId, "bot");
  for (const userId of config.blockedBotIds ?? []) addUser(userId, "bot");

  const kindOrder: Record<LarkWorkbenchContactKind, number> = { person: 0, group: 1, bot: 2 };
  const result: LarkWorkbenchContact[] = [];
  for (const contact of contacts.values()) {
    result.push(contact.blocked ? { ...contact, followed: false } : contact);
  }
  return result.sort(
    (a, b) =>
      kindOrder[a.kind] - kindOrder[b.kind] ||
      a.name.localeCompare(b.name, "zh-CN") ||
      a.id.localeCompare(b.id),
  );
}
