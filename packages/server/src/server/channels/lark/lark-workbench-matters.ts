import { createHash } from "node:crypto";
import type {
  LarkWorkbenchCategory,
  LarkWorkbenchMatter,
  LarkWorkbenchMessage,
} from "@getpaseo/protocol/channel/lark/workbench-types";

export const MATTER_SUMMARY_SURROUNDING = 3;
export const MATTER_SUMMARY_MAX_RADIUS = 50;
export const MATTER_SUMMARY_FALLBACK_RECENT = 50;
export const MATTER_SUMMARY_MAX_CONTEXT_MESSAGES = 500;

function sha256(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

export function matterIdFor(accountId: string, chatId: string): string {
  return sha256(["matter", accountId, chatId]);
}

export function messageDigest(message: LarkWorkbenchMessage): string {
  return sha256([
    message.messageId,
    message.content,
    message.deleted === true,
    message.edited === true,
    message.createTime,
    message.senderId,
    message.categories,
  ]);
}

function mergeCategories(
  existing: readonly LarkWorkbenchCategory[],
  incoming: readonly LarkWorkbenchCategory[],
): LarkWorkbenchCategory[] {
  const merged = existing.slice();
  for (const category of incoming) {
    if (!merged.includes(category)) merged.push(category);
  }
  return merged;
}

function sortMessages(messages: readonly LarkWorkbenchMessage[]): LarkWorkbenchMessage[] {
  return messages.slice().sort((a, b) => a.createTime - b.createTime || a.id.localeCompare(b.id));
}

function isMatchedMessage(message: LarkWorkbenchMessage): boolean {
  return !message.outbound && message.categories.length > 0;
}

function isMatterContextMessage(message: LarkWorkbenchMessage): boolean {
  return message.outbound || message.categories.length > 0;
}

export function chatSourceDigest(messages: readonly LarkWorkbenchMessage[]): string {
  return sha256(
    sortMessages(messages).map((message) => [
      message.messageId,
      message.chatId,
      message.content,
      message.deleted === true,
      message.edited === true,
      message.outbound,
      message.createTime,
      message.senderId,
      message.categories,
    ]),
  );
}

// oxlint-disable-next-line complexity -- Chat matters preserve source digests, completion and prior AI summary state deterministically.
export function buildChatMatter(input: {
  accountId: string;
  chatId: string;
  messages: readonly LarkWorkbenchMessage[];
  existing?: LarkWorkbenchMatter;
  reopen?: boolean;
}): LarkWorkbenchMatter | null {
  const sorted = sortMessages(
    input.messages.filter(
      (message) =>
        message.accountId === input.accountId &&
        message.chatId === input.chatId &&
        isMatterContextMessage(message),
    ),
  );
  if (!sorted.some(isMatchedMessage)) return null;
  const existing = input.existing;
  const digest = chatSourceDigest(sorted);
  const sourceChanged = !existing || existing.sourceDigest !== digest;
  const latest = sorted.at(-1)!;
  const previewMessage = sorted.toReversed().find((message) => isMatchedMessage(message)) ?? latest;
  const categories = sorted.reduce<LarkWorkbenchCategory[]>(
    (all, message) => mergeCategories(all, message.categories),
    [],
  );
  const senderIds: string[] = [];
  for (const message of sorted) {
    if (!senderIds.includes(message.senderId)) senderIds.push(message.senderId);
  }
  const relevant = sorted.filter(isMatchedMessage);
  const initiallyCompleted =
    existing?.completed ?? (relevant.length > 0 && relevant.every((message) => message.completed));
  const completed = initiallyCompleted && !input.reopen;
  return {
    id: matterIdFor(input.accountId, input.chatId),
    accountId: input.accountId,
    accountVersion: Math.max(
      existing?.accountVersion ?? 0,
      ...sorted.map((message) => message.accountVersion),
      1,
    ),
    chatId: input.chatId,
    chatType: sorted.some((message) => message.chatType === "group") ? "group" : "private",
    chatName: latest.chatName ?? existing?.chatName,
    categories,
    messageIds: sorted.map((message) => message.messageId),
    messageCount: sorted.length,
    senderIds,
    preview: previewMessage.deleted ? "消息已撤回" : previewMessage.content,
    previewSenderId: previewMessage.senderId,
    previewSenderName: previewMessage.senderName ?? previewMessage.senderId,
    firstMessageAt: sorted[0]!.createTime,
    lastMessageAt: latest.createTime,
    completed,
    completedAt: completed ? (existing?.completedAt ?? null) : null,
    summary: existing?.summary ?? "",
    summaryStatus: sourceChanged ? "pending" : (existing?.summaryStatus ?? "pending"),
    summaryError: sourceChanged ? null : existing?.summaryError,
    summaryUpdatedAt: existing?.summaryUpdatedAt ?? null,
    summarySourceMessageIds: existing?.summarySourceMessageIds ?? [],
    summaryContextDigests: existing?.summaryContextDigests,
    summaryRevision: sourceChanged
      ? (existing?.summaryRevision ?? 0) + 1
      : (existing?.summaryRevision ?? 1),
    sourceDigest: digest,
    subMatters: existing?.subMatters ?? [],
    ...(existing?.settings ? { settings: existing.settings } : {}),
  };
}

export function rebuildMattersFromMessages(
  messages: readonly LarkWorkbenchMessage[],
  existing: readonly LarkWorkbenchMatter[] = [],
): LarkWorkbenchMatter[] {
  const groups = new Map<string, LarkWorkbenchMessage[]>();
  for (const message of messages) {
    const key = JSON.stringify([message.accountId, message.chatId]);
    const group = groups.get(key);
    if (group) group.push(message);
    else groups.set(key, [message]);
  }
  const matters: LarkWorkbenchMatter[] = [];
  for (const group of groups.values()) {
    const first = group[0]!;
    const id = matterIdFor(first.accountId, first.chatId);
    const previous =
      existing.find((matter) => matter.id === id) ??
      existing.find(
        (matter) => matter.accountId === first.accountId && matter.chatId === first.chatId,
      );
    const matter = buildChatMatter({
      accountId: first.accountId,
      chatId: first.chatId,
      messages: group,
      existing: previous,
      reopen: false,
    });
    if (matter) matters.push(matter);
  }
  return matters;
}

export function syncMatterCompletion(
  matters: readonly LarkWorkbenchMatter[],
  messages: readonly LarkWorkbenchMessage[],
): LarkWorkbenchMatter[] {
  const byKey = new Map(
    messages.map((message) => [JSON.stringify([message.accountId, message.messageId]), message]),
  );
  return matters.map((matter) => {
    const linked = matter.messageIds
      .map((id) => byKey.get(JSON.stringify([matter.accountId, id])))
      .filter((message): message is LarkWorkbenchMessage => message !== undefined);
    if (!linked.length) return matter;
    const completed = linked.every((message) => message.completed);
    if (matter.completed === completed) return matter;
    return {
      ...matter,
      completed,
      completedAt: completed ? new Date().toISOString() : null,
    };
  });
}

export function selectMatterSummaryContext(
  messages: readonly LarkWorkbenchMessage[],
  options: {
    before?: number;
    after?: number;
    fallbackRecent?: number;
  } = {},
) {
  const sorted = sortMessages(messages);
  const before = Math.max(
    0,
    Math.min(MATTER_SUMMARY_MAX_RADIUS, options.before ?? MATTER_SUMMARY_SURROUNDING),
  );
  const after = Math.max(
    0,
    Math.min(MATTER_SUMMARY_MAX_RADIUS, options.after ?? MATTER_SUMMARY_SURROUNDING),
  );
  const fallbackRecent = Math.min(
    MATTER_SUMMARY_MAX_CONTEXT_MESSAGES,
    Math.max(1, options.fallbackRecent ?? MATTER_SUMMARY_FALLBACK_RECENT),
  );
  const mentionIndexes = sorted
    .map((message, index) => (message.categories.includes("mention") ? index : -1))
    .filter((index) => index >= 0);
  const isPrivate = sorted.some((message) => message.chatType === "private");
  const selected = new Set<number>();
  if (isPrivate) {
    for (let index = 0; index < sorted.length; index++) selected.add(index);
  } else if (mentionIndexes.length) {
    for (const index of mentionIndexes) {
      for (
        let candidate = Math.max(0, index - before);
        candidate <= Math.min(sorted.length - 1, index + after);
        candidate++
      )
        selected.add(candidate);
    }
  } else {
    for (let index = Math.max(0, sorted.length - fallbackRecent); index < sorted.length; index++)
      selected.add(index);
  }
  let indexes = Array.from(selected).sort((a, b) => a - b);
  if (indexes.length > MATTER_SUMMARY_MAX_CONTEXT_MESSAGES)
    indexes = indexes.slice(indexes.length - MATTER_SUMMARY_MAX_CONTEXT_MESSAGES);
  const selectedMessages = indexes.map((index) => sorted[index]!);
  return {
    messages: selectedMessages,
    sourceMessageIds: selectedMessages.map((message) => message.messageId),
    mentionMessageIds: mentionIndexes.map((index) => sorted[index]!.messageId),
    totalMessages: sorted.length,
    availableBefore: mentionIndexes.length ? Math.min(...mentionIndexes) : sorted.length,
    availableAfter: mentionIndexes.length ? sorted.length - 1 - Math.max(...mentionIndexes) : 0,
    radius: { before, after },
    digests: Object.fromEntries(
      selectedMessages.map((message) => [message.messageId, messageDigest(message)]),
    ),
  };
}
