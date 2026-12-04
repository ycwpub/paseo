import type {
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorFilter,
  LarkDirectory,
  LarkSubstituteAudienceConversationRule,
} from "@getpaseo/protocol/messages";

import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import {
  evaluateLarkMessageAudienceRules,
  isLarkMessageActiveTime,
} from "./lark-message-rule-matcher.js";

export function getLarkGroupMessageProcessorAudience(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  chatName: string | null;
  directory?: LarkDirectory | null;
  appId?: string | null;
}) {
  const { processor, event } = input;
  const appId = input.appId ?? "";
  const directory: LarkDirectory = input.directory ?? { users: [], chats: [] };
  const chats = directory.chats.filter(
    (chat) => !(chat.appId === appId && chat.chatId === event.chatId),
  );
  const resolvedDirectory = input.chatName
    ? {
        ...directory,
        chats: [
          ...chats,
          {
            appId,
            chatId: event.chatId,
            name: input.chatName,
            groupId:
              directory.chats.find((chat) => chat.appId === appId && chat.chatId === event.chatId)
                ?.groupId ?? event.chatId,
            updatedAt: "",
          },
        ],
      }
    : directory;
  return evaluateLarkMessageAudienceRules(
    {
      audienceAllowRuleGroups: processor.audienceAllowRuleGroups ?? [
        {
          id: "legacy",
          conversationRules: [{ id: "all", type: "all_groups" }],
          userRules: [{ id: "all", type: "all_users" }],
        },
      ],
      audienceDenyRuleGroups: processor.audienceDenyRuleGroups ?? [],
    },
    event,
    resolvedDirectory,
    appId,
  );
}

function isBotMessage(event: NormalizedLarkMessageEvent): boolean {
  const senderType = event.senderType?.trim().toLowerCase();
  return senderType === "app" || senderType === "bot";
}

function normalize(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? "";
}

function filterValue(
  filter: LarkGroupMessageProcessorFilter,
  event: NormalizedLarkMessageEvent,
  chatName: string | null,
): string {
  switch (filter.field) {
    case "group_chat_id":
      return event.chatId;
    case "group_name":
      return chatName ?? "";
    case "sender_open_id":
      return event.openId ?? "";
    case "sender_name":
      return event.displayName;
    case "message_content":
      return event.text;
  }
}

function matchesFilter(
  filter: LarkGroupMessageProcessorFilter,
  event: NormalizedLarkMessageEvent,
  chatName: string | null,
): boolean {
  const actual = filterValue(filter, event, chatName);
  if (filter.operator === "equals") {
    return normalize(actual) === normalize(filter.value);
  }
  if (filter.operator === "contains") {
    return normalize(actual).includes(normalize(filter.value));
  }
  try {
    return new RegExp(filter.value, "iu").test(actual);
  } catch {
    return false;
  }
}

export function matchLarkGroupMessageProcessor(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  chatName: string | null;
  directory?: LarkDirectory | null;
  appId?: string | null;
  now?: Date;
}): boolean {
  if (
    !input.processor.enabled ||
    input.event.chatType?.trim().toLowerCase() === "p2p" ||
    (isBotMessage(input.event) && input.processor.audienceAllowRuleGroups === undefined) ||
    !isLarkMessageActiveTime(input.processor.activeTimeRanges ?? [], input.now ?? new Date()) ||
    !getLarkGroupMessageProcessorAudience(input).passes
  ) {
    return false;
  }
  const excludes = input.processor.filters.filter((filter) => filter.effect === "exclude");
  if (excludes.some((filter) => matchesFilter(filter, input.event, input.chatName))) {
    return false;
  }
  const includesByField = new Map<
    LarkGroupMessageProcessorFilter["field"],
    LarkGroupMessageProcessorFilter[]
  >();
  for (const filter of input.processor.filters) {
    if (filter.effect !== "include") continue;
    const fieldFilters = includesByField.get(filter.field) ?? [];
    fieldFilters.push(filter);
    includesByField.set(filter.field, fieldFilters);
  }
  for (const filters of includesByField.values()) {
    if (!filters.some((filter) => matchesFilter(filter, input.event, input.chatName))) {
      return false;
    }
  }
  return true;
}

function matchesScanChat(
  rule: LarkSubstituteAudienceConversationRule,
  chat: { chatId: string; name: string | null },
): boolean {
  if (rule.type === "all" || rule.type === "all_groups" || rule.type === "group_ai_category")
    return true;
  if (rule.type === "group") return rule.chatId === chat.chatId || rule.groupId === chat.chatId;
  if (rule.type !== "group_name_regex") return false;
  try {
    return new RegExp(rule.pattern, "u").test(chat.name ?? "");
  } catch {
    return false;
  }
}

export function selectLarkGroupMessageProcessorScanChats<
  T extends { chatId: string; name: string | null },
>(processor: LarkGroupMessageProcessor, chats: readonly T[]): T[] {
  const allowsBots = (processor.audienceAllowRuleGroups ?? []).some((group) =>
    group.userRules.some((rule) =>
      ["all", "all_bots", "bot_app_id", "bot_name"].includes(rule.type),
    ),
  );
  return chats.filter((chat) => {
    const allow = processor.audienceAllowRuleGroups;
    if (
      allow &&
      !allow.some((group) => group.conversationRules.some((rule) => matchesScanChat(rule, chat)))
    )
      return false;
    // Sender-specific denies must be evaluated per message, never per chat.
    return !(processor.audienceDenyRuleGroups ?? []).some(
      (group) =>
        group.userRules.some(
          (rule) => rule.type === "all" || (rule.type === "all_users" && !allowsBots),
        ) &&
        group.conversationRules.some(
          (rule) => rule.type !== "group_ai_category" && matchesScanChat(rule, chat),
        ),
    );
  });
}
