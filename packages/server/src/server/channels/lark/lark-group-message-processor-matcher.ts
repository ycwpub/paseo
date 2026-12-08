import type {
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorFilter,
  LarkGroupMessageProcessorSenderKind,
  LarkGroupMessageProcessorSourcePolicy,
} from "@getpaseo/protocol/messages";

import type { LarkChannelBotInfo } from "./lark-client-adapter.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { isLarkMessageFromCurrentBot } from "./lark-substitute-bot-loop-guard.js";

export function resolveLarkGroupMessageProcessorSenderKind(
  event: NormalizedLarkMessageEvent,
): LarkGroupMessageProcessorSenderKind {
  const senderType = event.senderType?.trim().toLowerCase();
  if (senderType === "app") return "app";
  if (senderType === "bot") return "bot";
  return "human";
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

function matchesSenderKind(
  policy: LarkGroupMessageProcessorSourcePolicy,
  event: NormalizedLarkMessageEvent,
): boolean {
  return policy.kinds.includes(resolveLarkGroupMessageProcessorSenderKind(event));
}

function matchesSenderId(
  policy: LarkGroupMessageProcessorSourcePolicy,
  event: NormalizedLarkMessageEvent,
): boolean {
  if (policy.senderIds.length === 0) return true;
  const candidates = [event.openId, event.senderAppId, event.unionId]
    .map((value) => value?.trim())
    .filter((value): value is string => Boolean(value));
  // A sender whose identity cannot be resolved must not pass merely because the
  // available identifiers differ from the configured ones.
  if (candidates.length === 0) return false;
  return policy.senderIds.some((id) => candidates.includes(id.trim()));
}

export function matchLarkGroupMessageProcessor(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  chatName: string | null;
  botIdentity?: Pick<LarkChannelBotInfo, "openId" | "appId"> | null;
  configuredAppId?: string | null;
}): boolean {
  if (!input.processor.enabled || input.event.chatType?.trim().toLowerCase() === "p2p") {
    return false;
  }
  if (
    isLarkMessageFromCurrentBot(
      input.event,
      input.botIdentity ?? null,
      input.configuredAppId ?? null,
    )
  ) {
    return false;
  }
  const policy = input.processor.source ?? { kinds: ["human"], senderIds: [] };
  if (!matchesSenderKind(policy, input.event)) return false;
  if (!matchesSenderId(policy, input.event)) return false;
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
