import type {
  LarkWorkbenchConfig,
  LarkWorkbenchConversation,
} from "@getpaseo/protocol/channel/lark/workbench-types";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

function structuredAtAll(value: unknown, depth = 0): boolean {
  if (!value || typeof value !== "object" || depth > 32) return false;
  if (Array.isArray(value)) return value.some((item) => structuredAtAll(item, depth + 1));
  const record = value as Record<string, unknown>;
  if (record.at_all === true || record.atAll === true) return true;
  if (record.tag === 5 || record.tag === "at") {
    const property =
      record.property && typeof record.property === "object"
        ? (record.property as Record<string, unknown>)
        : record;
    if (["all", "0"].includes(String(property.userId ?? property.user_id ?? ""))) return true;
  }
  return Object.values(record).some((item) => structuredAtAll(item, depth + 1));
}

export function workbenchSenderType(raw: Record<string, unknown>): "human" | "bot" | "unknown" {
  if (raw.senderChatterType === 2 || raw.fromType === 2) return "bot";
  if (raw.senderChatterType === 1 || raw.fromType === 1) return "human";
  return "unknown";
}
export function isIgnoredWorkbenchMessage(
  config: LarkWorkbenchConfig,
  message: Pick<LarkIncomingMessage, "chatId" | "fromId">,
): boolean {
  return (
    config.ignoredChatIds?.includes(message.chatId) === true ||
    config.ignoredBotIds?.includes(message.fromId) === true
  );
}
function belowMemberLimit(count: number | undefined, limit: number | null) {
  return limit !== null && count !== undefined && count < limit;
}
function hasCompleteRoster(conversation?: LarkWorkbenchConversation) {
  const count = conversation?.memberCount;
  const memberIds = conversation?.memberIds;
  return (
    conversation?.membersComplete === true &&
    memberIds !== undefined &&
    count !== undefined &&
    Number.isInteger(count) &&
    count > 0 &&
    memberIds.length === count &&
    new Set(memberIds).size === count &&
    memberIds.every((id) => id.trim().length > 0)
  );
}
export function evaluateWorkbenchGroupRules(
  config: LarkWorkbenchConfig,
  message: LarkIncomingMessage,
  conversation?: LarkWorkbenchConversation,
) {
  const watch = config.watchedGroupRule;
  const count = conversation?.memberCount;
  const memberIds = conversation?.memberIds;
  const membershipKnown = conversation?.membersComplete === true && memberIds !== undefined;
  const watched =
    !config.excludedWatchedChatIds?.includes(message.chatId) &&
    (config.watchedChatIds?.includes(message.chatId) === true ||
      Boolean(
        watch &&
        membershipKnown &&
        watch.userIds.some((id) => conversation!.memberIds!.includes(id)) &&
        (watch.maxMemberCount === null || belowMemberLimit(count, watch.maxMemberCount)),
      ));
  const all = config.mentionAllRule;
  const atAll =
    message.atUserIds.some((id) => id === "all" || id === "0") || structuredAtAll(message.raw);
  const mentionAll = Boolean(
    atAll &&
    all &&
    (all.senderIds.includes(message.fromId) ||
      (hasCompleteRoster(conversation) && belowMemberLimit(count, all.maxMemberCount))),
  );
  return {
    watched,
    mentionAll,
    membershipKnown,
    error:
      watch && !membershipKnown
        ? "Group membership is unavailable; membership rule was not evaluated."
        : null,
  };
}
