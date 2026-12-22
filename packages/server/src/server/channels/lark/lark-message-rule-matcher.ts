import type {
  LarkDirectory,
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteAudienceUserRule,
  LarkSubstituteMessageRule,
  LarkSubstituteTimeRange,
} from "@getpaseo/protocol/messages";
import {
  resolveLarkMessageRuleInput,
  getLarkMessageRuleTree,
  type LarkRuleTreeConfig,
} from "@getpaseo/protocol/messages";
import { evaluateLarkRuleTree, evaluateLarkRuleTreePolicy } from "./lark-rule-tree.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { evaluateLarkPythonMessagePredicate as evaluateLarkPythonPredicate } from "./lark-python-message-predicate.js";
import {
  describeLarkAudienceRuleGroup,
  describeLarkConversationRule,
  describeLarkMessageRule,
  describeLarkUserRule,
  summarizeRuleLabels,
} from "./lark-rule-description.js";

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
  error?: string | null;
  aiAllowRules: string[];
  aiDenyRules: string[];
  staticAllow: boolean;
  staticDeny: boolean;
  allowExists: boolean;
  matchedDenyRule?: LarkSubstituteMessageRule | null;
  failureReason?: string | null;
}

export async function evaluateLarkMessageRuleConfig(
  config: LarkRuleTreeConfig,
  event: NormalizedLarkMessageEvent,
  python: LarkPythonPredicate = evaluateLarkPythonPredicate,
): Promise<LarkMessageRuleEvaluation> {
  const rules = (kind: "allow" | "deny"): LarkSubstituteMessageRule[] => {
    const tree = getLarkMessageRuleTree(config, kind);
    return tree?.type === "or"
      ? tree.children.flatMap((node) =>
          node.type === "leaf" && node.scope === "message" ? [node.rule] : [],
        )
      : [];
  };
  const legacy = await evaluateLarkMessageRules(
    config.messageAllowTree === undefined ? rules("allow") : [],
    config.messageDenyTree === undefined ? rules("deny") : [],
    event.text,
    python,
    event.rawMessage,
  );
  if (config.messageAllowTree === undefined && config.messageDenyTree === undefined) return legacy;
  const result = await evaluateLarkRuleTreePolicy(
    config.messageAllowTree ?? null,
    config.messageDenyTree ?? null,
    { event, python },
    false,
  );
  const staticDeny = legacy.staticDeny || result.staticDeny || !!result.error;
  const allowExists =
    config.messageAllowTree === undefined ? legacy.allowExists : !!config.messageAllowTree;
  const staticAllow =
    config.messageAllowTree === undefined ? legacy.staticAllow : result.staticAllow;
  const aiAllowRules =
    config.messageAllowTree === undefined ? legacy.aiAllowRules : result.allowRules;
  const failureReason = result.error
    ? null
    : resolveMessageRuleFailureReason({
        staticDeny,
        staticAllow,
        allowExists,
        aiAllowRules,
        matchedDenyLabels: [
          ...(legacy.staticDeny && legacy.matchedDenyRule
            ? [describeLarkMessageRule(legacy.matchedDenyRule)]
            : []),
          ...result.denyMatchedRules,
        ],
        allowLabels:
          config.messageAllowTree !== undefined
            ? result.allowUnmatchedRules
            : rules("allow").map(describeLarkMessageRule),
      });
  return {
    aiAllowRules,
    aiDenyRules: config.messageDenyTree === undefined ? legacy.aiDenyRules : result.denyRules,
    staticAllow,
    staticDeny,
    allowExists,
    error: result.error,
    ...(failureReason ? { failureReason } : {}),
  };
}

function resolveMessageRuleFailureReason(input: {
  staticDeny: boolean;
  staticAllow: boolean;
  allowExists: boolean;
  aiAllowRules: string[];
  matchedDenyLabels: string[];
  allowLabels: string[];
}): string | null {
  if (input.staticDeny) {
    const detail = summarizeRuleLabels(input.matchedDenyLabels);
    return detail ? `命中消息拒绝规则（黑名单）：${detail}` : "命中消息拒绝规则（黑名单）";
  }
  if (input.allowExists && !input.staticAllow && input.aiAllowRules.length === 0) {
    const detail = summarizeRuleLabels(input.allowLabels);
    return detail ? `未命中消息允许规则（白名单）：${detail}` : "未命中消息允许规则（白名单）";
  }
  return null;
}

function testMessageRegex(pattern: string, text: string): boolean {
  try {
    return new RegExp(pattern, "u").test(text);
  } catch {
    return false;
  }
}

export async function testStaticMessageRule(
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
  let matchedDenyRule: LarkSubstituteMessageRule | null = null;
  for (const rule of deny) {
    if (rule.type === "ai") {
      aiDenyRules.push(rule.description);
    } else if (!staticDeny && (await testStaticMessageRule(rule, text, python, rawMessage))) {
      staticDeny = true;
      matchedDenyRule = rule;
    }
  }
  for (const rule of allow) {
    if (rule.type === "ai") {
      aiAllowRules.push(rule.description);
    } else {
      staticAllow ||= await testStaticMessageRule(rule, text, python, rawMessage);
    }
  }
  const allowExists = allow.length > 0;
  const failureReason = resolveMessageRuleFailureReason({
    staticDeny,
    staticAllow,
    allowExists,
    aiAllowRules,
    matchedDenyLabels: matchedDenyRule ? [describeLarkMessageRule(matchedDenyRule)] : [],
    allowLabels: allow.map(describeLarkMessageRule),
  });
  return {
    aiAllowRules,
    aiDenyRules,
    staticAllow,
    staticDeny,
    allowExists,
    ...(matchedDenyRule ? { matchedDenyRule } : {}),
    ...(failureReason ? { failureReason } : {}),
  };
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

export async function matchesUserRule(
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

export async function matchesConversationRule(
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

async function findMatchingUserRule(
  group: LarkSubstituteAudienceRuleGroup,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
): Promise<LarkSubstituteAudienceUserRule | null> {
  for (const rule of group.userRules) {
    if (await matchesUserRule(rule, event, directory, appId, python)) return rule;
  }
  return null;
}

function isGroup(event: NormalizedLarkMessageEvent): boolean {
  return event.chatType?.toLowerCase() !== "p2p";
}

interface AudienceGroupEvaluation {
  staticMatch: boolean;
  aiRules: string[];
  matchedRule: LarkSubstituteAudienceConversationRule | null;
}

async function evaluateRuleGroupConversation(
  group: LarkSubstituteAudienceRuleGroup,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
  context?: LarkConversationRuleContext,
): Promise<AudienceGroupEvaluation> {
  let matchedRule: LarkSubstituteAudienceConversationRule | null = null;
  for (const rule of group.conversationRules) {
    if (
      rule.type !== "group_ai_category" &&
      (await matchesConversationRule(rule, event, directory, appId, python, context))
    ) {
      matchedRule = rule;
      break;
    }
  }
  const aiRules = isGroup(event)
    ? group.conversationRules.flatMap((rule) =>
        rule.type === "group_ai_category" ? [rule.description] : [],
      )
    : [];
  return { staticMatch: matchedRule !== null, aiRules, matchedRule };
}

interface AudienceRuleGroupMatch {
  conversationRule: LarkSubstituteAudienceConversationRule;
  userRule: LarkSubstituteAudienceUserRule;
}

async function evaluateRuleGroups(
  groups: readonly LarkSubstituteAudienceRuleGroup[],
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate,
  context?: LarkConversationRuleContext,
  trackConversationProgress = false,
): Promise<{
  hasStaticMatch: boolean;
  aiRules: string[];
  conversationMatch: boolean;
  matches: AudienceRuleGroupMatch[];
}> {
  let hasStaticMatch = false;
  let conversationMatch = false;
  const aiRules: string[] = [];
  const matches: AudienceRuleGroupMatch[] = [];
  for (const group of groups) {
    const userRule = await findMatchingUserRule(group, event, directory, appId, python);
    if (!userRule && !trackConversationProgress) continue;
    const conversation = await evaluateRuleGroupConversation(
      group,
      event,
      directory,
      appId,
      python,
      context,
    );
    conversationMatch ||= conversation.staticMatch;
    if (userRule) {
      hasStaticMatch ||= conversation.staticMatch;
      aiRules.push(...conversation.aiRules);
      if (conversation.matchedRule) {
        matches.push({ conversationRule: conversation.matchedRule, userRule });
      }
    }
  }
  return { hasStaticMatch, aiRules, conversationMatch, matches };
}

function formatAudienceDenyReason(matches: readonly AudienceRuleGroupMatch[]): string {
  const labels = matches.map(
    ({ conversationRule, userRule }) =>
      `${describeLarkConversationRule(conversationRule)} + ${describeLarkUserRule(userRule)}`,
  );
  const detail = summarizeRuleLabels(labels);
  return detail ? `命中群/用户拒绝规则（黑名单）：${detail}` : "命中群/用户拒绝规则（黑名单）";
}

function formatAudienceAllowReason(groups: readonly LarkSubstituteAudienceRuleGroup[]): string {
  const detail = summarizeRuleLabels(groups.map(describeLarkAudienceRuleGroup));
  return detail ? `未命中群/用户允许规则（白名单）：${detail}` : "未命中群/用户允许规则（白名单）";
}

export interface LarkAudienceRuleEvaluation {
  error?: string | null;
  passes: boolean;
  groupAllowRules: string[];
  groupDenyRules: string[];
  groupWhitelistMatched: boolean;
  groupUserWhitelistMatched: boolean;
  failureReason?: string | null;
}

export async function evaluateLarkMessageAudienceRules(
  rules: {
    audienceAllowRuleGroups: readonly LarkSubstituteAudienceRuleGroup[];
    audienceDenyRuleGroups: readonly LarkSubstituteAudienceRuleGroup[];
  } & Pick<LarkRuleTreeConfig, "audienceAllowTree" | "audienceDenyTree">,
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
  python: LarkPythonPredicate = evaluateLarkPythonPredicate,
  context?: LarkConversationRuleContext,
  trackWhitelistProgress = false,
): Promise<LarkAudienceRuleEvaluation> {
  if (rules.audienceAllowTree !== undefined || rules.audienceDenyTree !== undefined) {
    return evaluateLarkAudienceTreeRules(
      rules,
      event,
      directory,
      appId,
      python,
      context,
      trackWhitelistProgress,
    );
  }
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
      failureReason: formatAudienceDenyReason(deny.matches),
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
    return {
      passes: false,
      groupAllowRules: [],
      groupDenyRules: [],
      ...progress,
      failureReason: deny.hasStaticMatch
        ? formatAudienceDenyReason(deny.matches)
        : formatAudienceAllowReason(rules.audienceAllowRuleGroups),
    };
  }
  return {
    passes: true,
    groupAllowRules: allow.hasStaticMatch ? [] : Array.from(new Set(allow.aiRules)),
    groupDenyRules: Array.from(new Set(deny.aiRules)),
    ...progress,
  };
}

async function evaluateLarkAudienceTreeRules(
  ...args: Parameters<typeof evaluateLarkMessageAudienceRules>
): Promise<LarkAudienceRuleEvaluation> {
  const [
    rules,
    event,
    directory,
    appId,
    python = evaluateLarkPythonPredicate,
    context,
    trackWhitelistProgress = false,
  ] = args;
  const allow = rules.audienceAllowTree ?? null;
  const treeContext = { event, directory, appId, python, conversationContext: context };
  const result = await evaluateLarkRuleTreePolicy(
    allow,
    rules.audienceDenyTree ?? null,
    treeContext,
    true,
  );
  const legacyAllow =
    rules.audienceAllowTree === undefined
      ? await evaluateRuleGroups(
          rules.audienceAllowRuleGroups,
          event,
          directory,
          appId,
          python,
          context,
          trackWhitelistProgress,
        )
      : null;
  const legacyDeny =
    rules.audienceDenyTree === undefined
      ? await evaluateRuleGroups(
          rules.audienceDenyRuleGroups,
          event,
          directory,
          appId,
          python,
          context,
        )
      : null;
  let conversationMatch = false;
  if (trackWhitelistProgress && allow) {
    try {
      conversationMatch =
        (await evaluateLarkRuleTree(allow, { ...treeContext, conversationOnly: true })) === true;
    } catch {
      /* The policy result already contains the diagnostic. */
    }
  }
  return summarizeAudienceTreePolicy(
    result,
    legacyAllow,
    legacyDeny,
    rules.audienceAllowRuleGroups,
    conversationMatch,
    trackWhitelistProgress,
  );
}

function summarizeAudienceTreePolicy(
  result: Awaited<ReturnType<typeof evaluateLarkRuleTreePolicy>>,
  legacyAllow: Awaited<ReturnType<typeof evaluateRuleGroups>> | null,
  legacyDeny: Awaited<ReturnType<typeof evaluateRuleGroups>> | null,
  legacyAllowGroups: readonly LarkSubstituteAudienceRuleGroup[],
  conversationMatch: boolean,
  trackWhitelistProgress: boolean,
): LarkAudienceRuleEvaluation {
  const allowMatch = legacyAllow?.hasStaticMatch ?? result.staticAllow;
  let allowAI = result.allowRules;
  if (legacyAllow) {
    allowAI = allowMatch ? [] : Array.from(new Set(legacyAllow.aiRules));
  }
  const denyMatch = legacyDeny?.hasStaticMatch ?? result.staticDeny;
  const passes = !result.error && !denyMatch && (allowMatch || allowAI.length > 0);
  const denyAI = legacyDeny ? Array.from(new Set(legacyDeny.aiRules)) : result.denyRules;
  const failureReason = resolveAudienceTreeFailureReason({
    passes,
    error: result.error,
    denyMatch,
    allowMatch,
    allowAI,
    denyMatchedLabels: legacyDeny
      ? legacyDeny.matches.map(
          ({ conversationRule, userRule }) =>
            `${describeLarkConversationRule(conversationRule)} + ${describeLarkUserRule(userRule)}`,
        )
      : result.denyMatchedRules,
    allowUnmatchedLabels: legacyAllow
      ? legacyAllowGroups.map(describeLarkAudienceRuleGroup)
      : result.allowUnmatchedRules,
  });
  return {
    passes,
    groupAllowRules: passes ? allowAI : [],
    groupDenyRules: passes ? denyAI : [],
    groupWhitelistMatched:
      legacyAllow?.conversationMatch ??
      (trackWhitelistProgress ? conversationMatch : result.staticAllow),
    groupUserWhitelistMatched: allowMatch,
    error: result.error,
    ...(failureReason ? { failureReason } : {}),
  };
}

function resolveAudienceTreeFailureReason(input: {
  passes: boolean;
  error?: string | null;
  denyMatch: boolean;
  allowMatch: boolean;
  allowAI: string[];
  denyMatchedLabels: string[];
  allowUnmatchedLabels: string[];
}): string | null {
  if (input.passes || input.error) return null;
  if (input.denyMatch) {
    const detail = summarizeRuleLabels(input.denyMatchedLabels);
    return detail ? `命中群/用户拒绝规则（黑名单）：${detail}` : "命中群/用户拒绝规则（黑名单）";
  }
  if (!input.allowMatch && input.allowAI.length === 0) {
    const detail = summarizeRuleLabels(input.allowUnmatchedLabels);
    return detail
      ? `未命中群/用户允许规则（白名单）：${detail}`
      : "未命中群/用户允许规则（白名单）";
  }
  return "群或用户规则未通过";
}
