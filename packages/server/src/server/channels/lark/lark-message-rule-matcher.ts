import type {
  LarkDirectory,
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteAudienceUserRule,
  LarkSubstituteMessageRule,
  LarkSubstituteTimeRange,
} from "@getpaseo/protocol/messages";
import { resolveLarkMessageRuleInput } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { evaluateLarkPythonMessagePredicate as evaluateLarkPythonPredicate } from "./lark-python-message-predicate.js";

export type LarkPythonPredicate = typeof evaluateLarkPythonPredicate;

/** Optional conversation-scoped fetchers needed by async conversation rules. */
export interface LarkConversationRuleContext {
  /**
   * Resolve the earliest readable message text in a group chat. Rules such as
   * `group_first_message_regex` depend on it. Returns null when unavailable.
   */
  fetchFirstGroupMessageText?: (chatId: string) => Promise<string | null>;
}

export interface LarkMessageRuleEvaluation {
  aiAllowRules: string[];
  aiDenyRules: string[];
  staticAllow: boolean;
  staticDeny: boolean;
  allowExists: boolean;
}

function testMessageRegex(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, "u").test(text);
  } catch {
    return false;
  }
}

async function testStaticMessageRule(
  rule: Exclude<LarkSubstituteMessageRule, { type: "ai" }>,
  messageText: string,
  python: LarkPythonPredicate,
  rawMessage?: Record<string, unknown>,
): Promise<boolean> {
  const text = resolveLarkMessageRuleInput({ input: rule.input, text: messageText, rawMessage });
  if (text === null) return false;
  switch (rule.type) {
    case "regex":
      return testMessageRegex(rule.pattern, text);
    case "python":
      return await python(rule.script, text, {
        message: rawMessage,
        messageText,
      });
    case "equals":
      return text === rule.value;
    case "contains":
      return text.includes(rule.value);
    case "not_contains":
      return !text.includes(rule.value);
    case "starts_with":
      return text.startsWith(rule.value);
    case "ends_with":
      return text.endsWith(rule.value);
  }
}

export async function evaluateLarkMessageRules(
  allow: readonly LarkSubstituteMessageRule[],
  deny: readonly LarkSubstituteMessageRule[],
  text: string,
  python: LarkPythonPredicate = evaluateLarkPythonPredicate,
  rawMessage?: Record<string, unknown>,
): Promise<LarkMessageRuleEvaluation> {
  const aiAllowRules: string[] = [];
  const aiDenyRules: string[] = [];
  let staticAllow = false;
  let staticDeny = false;
  for (const rule of deny) {
    if (rule.type === "ai") {
      aiDenyRules.push(rule.description);
    } else {
      staticDeny ||= await testStaticMessageRule(rule, text, python, rawMessage);
    }
  }
  for (const rule of allow) {
    if (rule.type === "ai") {
      aiAllowRules.push(rule.description);
    } else {
      staticAllow ||= await testStaticMessageRule(rule, text, python, rawMessage);
    }
  }
  return { aiAllowRules, aiDenyRules, staticAllow, staticDeny, allowExists: allow.length > 0 };
}

export interface LarkMessageRuleDecision {
  proceed: boolean;
  aiAllowRules: string[];
  aiDenyRules: string[];
}

export function resolveLarkMessageRuleDecision(
  evaluation: LarkMessageRuleEvaluation,
): LarkMessageRuleDecision {
  if (evaluation.staticDeny) {
    return { proceed: false, aiAllowRules: [], aiDenyRules: [] };
  }
  if (evaluation.allowExists && !evaluation.staticAllow && evaluation.aiAllowRules.length === 0) {
    return { proceed: false, aiAllowRules: [], aiDenyRules: [] };
  }
  return {
    proceed: true,
    aiAllowRules: evaluation.staticAllow ? [] : evaluation.aiAllowRules,
    aiDenyRules: evaluation.aiDenyRules,
  };
}

function getLocalTimeParts(date: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const weekdayName = parts.find((part) => part.type === "weekday")?.value ?? "Sun";
  const weekdayIndex = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekdayName);
  const weekday = weekdayIndex === 0 ? 7 : Math.max(weekdayIndex, 1);
  const hour = Number(parts.find((part) => part.type === "hour")?.value ?? 0);
  const minute = Number(parts.find((part) => part.type === "minute")?.value ?? 0);
  return { weekday: Math.max(weekday, 0), minutes: hour * 60 + minute };
}

function parseMinutes(value: string): number {
  const [hours = "0", minutes = "0"] = value.split(":");
  return Number(hours) * 60 + Number(minutes);
}

export function isLarkMessageActiveTime(
  ranges: readonly LarkSubstituteTimeRange[],
  now: Date,
): boolean {
  if (ranges.length === 0) return true;
  return ranges.some((range) => {
    const local = getLocalTimeParts(now, range.timezone);
    const start = parseMinutes(range.startTime);
    const end = parseMinutes(range.endTime);
    if (start === end) return range.weekdays.includes(local.weekday);
    if (start < end) {
      return (
        range.weekdays.includes(local.weekday) && local.minutes >= start && local.minutes < end
      );
    }
    const previousWeekday = local.weekday === 1 ? 7 : local.weekday - 1;
    return (
      (range.weekdays.includes(local.weekday) && local.minutes >= start) ||
      (range.weekdays.includes(previousWeekday) && local.minutes < end)
    );
  });
}

function findDirectoryUser(
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
): LarkDirectory["users"][number] | undefined {
  return directory?.users.find((entry) => entry.appId === appId && entry.openId === event.openId);
}

function normalizeIdentity(value: string | null | undefined): string {
  return value?.trim().toLocaleLowerCase() ?? "";
}

function isBotSender(event: NormalizedLarkMessageEvent): boolean {
  const senderType = event.senderType?.trim().toLocaleLowerCase();
  return senderType === "app" || senderType === "bot";
}

async function matchesUserRule(
  rule: LarkSubstituteAudienceUserRule,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
): Promise<boolean> {
  const botSender = isBotSender(event);
  if (rule.type === "all") return true;
  if (rule.type === "all_bots") return botSender;
  if (rule.type === "bot_app_id") {
    return botSender && normalizeIdentity(rule.appId) === normalizeIdentity(event.senderAppId);
  }
  if (rule.type === "bot_name") {
    return botSender && normalizeIdentity(rule.name) === normalizeIdentity(event.displayName);
  }
  if (botSender) return false;
  if (rule.type === "all_users") return true;
  if (rule.type === "user_open_id") return rule.openId === event.openId;
  if (rule.type === "python") {
    return await python(rule.script, event.openId ?? "", {
      message: event.rawMessage,
      messageText: event.text,
    });
  }
  if (rule.openId && rule.openId === event.openId) return true;
  const user = findDirectoryUser(event, directory, appId);
  if (rule.type === "user_email") {
    return normalizeIdentity(rule.email) === normalizeIdentity(user?.email);
  }
  return [event.displayName, user?.displayName].some(
    (name) => normalizeIdentity(rule.name) === normalizeIdentity(name),
  );
}

async function matchesGroupFirstMessageRegex(
  pattern: string,
  event: NormalizedLarkMessageEvent,
  context?: LarkConversationRuleContext,
): Promise<boolean> {
  const firstText = await context?.fetchFirstGroupMessageText?.(event.chatId);
  if (!firstText) return false;
  try {
    return new RegExp(pattern, "u").test(firstText);
  } catch {
    return false;
  }
}

async function matchesConversationRule(
  rule: Exclude<LarkSubstituteAudienceConversationRule, { type: "group_ai_category" }>,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
  context?: LarkConversationRuleContext,
): Promise<boolean> {
  const group = isGroup(event);
  if (rule.type === "all") return true;
  if (rule.type === "bot") return isBotSender(event);
  if (rule.type === "private") return !group && !isBotSender(event);
  if (!group) return false;
  if (rule.type === "all_groups") return true;
  if (rule.type === "python") {
    return await python(rule.script, event.chatId, {
      message: event.rawMessage,
      messageText: event.text,
    });
  }
  if (rule.type === "group_first_message_regex") {
    return await matchesGroupFirstMessageRegex(rule.pattern, event, context);
  }
  const chat = directory?.chats.find(
    (entry) => entry.appId === appId && entry.chatId === event.chatId,
  );
  if (rule.type === "group") {
    return (
      rule.chatId === event.chatId ||
      Boolean(rule.groupId && (rule.groupId === chat?.groupId || rule.groupId === event.chatId))
    );
  }
  try {
    return Boolean(chat?.name && new RegExp(rule.pattern, "u").test(chat.name));
  } catch {
    return false;
  }
}

async function matchesRuleGroupUser(
  group: LarkSubstituteAudienceRuleGroup,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
): Promise<boolean> {
  for (const rule of group.userRules) {
    if (await matchesUserRule(rule, event, directory, appId, python)) return true;
  }
  return false;
}

function isGroup(event: NormalizedLarkMessageEvent): boolean {
  return event.chatType?.toLowerCase() !== "p2p";
}

interface AudienceGroupEvaluation {
  staticMatch: boolean;
  aiRules: string[];
}

async function evaluateRuleGroupConversation(
  group: LarkSubstituteAudienceRuleGroup,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
  context?: LarkConversationRuleContext,
): Promise<AudienceGroupEvaluation> {
  let staticMatch = false;
  for (const rule of group.conversationRules) {
    if (
      rule.type !== "group_ai_category" &&
      (await matchesConversationRule(rule, event, directory, appId, python, context))
    ) {
      staticMatch = true;
      break;
    }
  }
  const aiRules = isGroup(event)
    ? group.conversationRules.flatMap((rule) =>
        rule.type === "group_ai_category" ? [rule.description] : [],
      )
    : [];
  return { staticMatch, aiRules };
}

async function evaluateRuleGroups(
  groups: readonly LarkSubstituteAudienceRuleGroup[],
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
  context?: LarkConversationRuleContext,
  trackConversationProgress = false,
): Promise<{ hasStaticMatch: boolean; aiRules: string[]; conversationMatch: boolean }> {
  let hasStaticMatch = false;
  let conversationMatch = false;
  const aiRules: string[] = [];
  for (const group of groups) {
    const userMatches = await matchesRuleGroupUser(group, event, directory, appId, python);
    if (!userMatches && !trackConversationProgress) continue;
    const conversation = await evaluateRuleGroupConversation(
      group,
      event,
      directory,
      appId,
      python,
      context,
    );
    conversationMatch ||= conversation.staticMatch;
    if (userMatches) {
      hasStaticMatch ||= conversation.staticMatch;
      aiRules.push(...conversation.aiRules);
    }
  }
  return { hasStaticMatch, aiRules, conversationMatch };
}

export interface LarkAudienceRuleEvaluation {
  passes: boolean;
  groupAllowRules: string[];
  groupDenyRules: string[];
  groupWhitelistMatched: boolean;
  groupUserWhitelistMatched: boolean;
}

export async function evaluateLarkMessageAudienceRules(
  rules: {
    audienceAllowRuleGroups: readonly LarkSubstituteAudienceRuleGroup[];
    audienceDenyRuleGroups: readonly LarkSubstituteAudienceRuleGroup[];
  },
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate = evaluateLarkPythonPredicate,
  context?: LarkConversationRuleContext,
  trackWhitelistProgress = false,
): Promise<LarkAudienceRuleEvaluation> {
  const deny = await evaluateRuleGroups(
    rules.audienceDenyRuleGroups,
    event,
    directory,
    appId,
    python,
    context,
  );
  if (deny.hasStaticMatch && !trackWhitelistProgress) {
    return {
      passes: false,
      groupAllowRules: [],
      groupDenyRules: [],
      groupWhitelistMatched: false,
      groupUserWhitelistMatched: false,
    };
  }
  const allow = await evaluateRuleGroups(
    rules.audienceAllowRuleGroups,
    event,
    directory,
    appId,
    python,
    context,
    trackWhitelistProgress,
  );
  const progress = {
    groupWhitelistMatched: allow.conversationMatch,
    groupUserWhitelistMatched: allow.hasStaticMatch,
  };
  if (deny.hasStaticMatch || (!allow.hasStaticMatch && allow.aiRules.length === 0)) {
    return { passes: false, groupAllowRules: [], groupDenyRules: [], ...progress };
  }
  return {
    passes: true,
    groupAllowRules: allow.hasStaticMatch ? [] : Array.from(new Set(allow.aiRules)),
    groupDenyRules: Array.from(new Set(deny.aiRules)),
    ...progress,
  };
}
