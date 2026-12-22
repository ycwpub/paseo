import type { LarkDirectory, LarkSubstituteMode } from "@getpaseo/protocol/messages";
import {
  evaluateLarkMessageAudienceRules,
  evaluateLarkMessageRuleConfig,
  isLarkMessageActiveTime,
  resolveLarkMessageRuleDecision,
  type LarkAudienceRuleEvaluation,
  type LarkConversationRuleContext,
  type LarkMessageRuleDecision,
  type LarkMessageRuleEvaluation,
  type LarkPythonPredicate,
} from "./lark-message-rule-matcher.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { evaluateLarkPythonMessagePredicate as evaluateLarkPythonPredicate } from "./lark-python-message-predicate.js";
import { getLarkSubstituteRuleLists } from "./lark-substitute-rule-lists.js";
import { shouldRecordLarkWhitelistTask } from "./lark-task-list-scope.js";

export interface MatchedLarkSubstituteMode {
  mode: LarkSubstituteMode;
  substituteUser: { openId: string; name: string | null; email: string | null };
  messageAllowRules: string[];
  messageDenyRules: string[];
  groupAllowRules: string[];
  groupDenyRules: string[];
  groupContext: { chatId: string; name: string | null } | null;
  recordOnRejection?: boolean;
}

export function isLarkSubstituteModeActive(mode: LarkSubstituteMode, now: Date): boolean {
  return isLarkMessageActiveTime(mode.activeTimeRanges, now);
}

export function isLarkSubstituteMessageTriggered(
  authorizedUserOpenId: string,
  event: NormalizedLarkMessageEvent,
): boolean {
  if (event.chatType?.toLowerCase() === "p2p") return true;
  return (event.mentions ?? []).some((mention) => mention.openId === authorizedUserOpenId);
}

function getGroupContext(
  event: NormalizedLarkMessageEvent,
  directory: LarkDirectory | null,
  appId: string | null,
): MatchedLarkSubstituteMode["groupContext"] {
  if (event.chatType?.toLowerCase() === "p2p") return null;
  const chat = directory?.chats.find(
    (entry) => entry.appId === appId && entry.chatId === event.chatId,
  );
  return { chatId: event.chatId, name: chat?.name?.trim() || null };
}

function eligibleMode(mode: LarkSubstituteMode, botId: string): boolean {
  return mode.enabled && mode.botId === botId;
}

function skipAudience(passes: boolean, trackProgress: boolean, error?: string | null): boolean {
  return !passes && !trackProgress && !error;
}

interface MatchLarkSubstituteModeInput {
  modes: readonly LarkSubstituteMode[];
  botId: string;
  appId: string | null;
  event: NormalizedLarkMessageEvent;
  directory: LarkDirectory | null;
  authorizedUser: MatchedLarkSubstituteMode["substituteUser"] | null;
  now?: Date;
  python?: LarkPythonPredicate;
  conversationContext?: LarkConversationRuleContext;
  onRejected?: (matched: MatchedLarkSubstituteMode, reason: string) => Promise<void>;
  onUnmatched?: (reason: string) => void;
}

type SubstituteModeAttempt =
  | { kind: "matched"; matched: MatchedLarkSubstituteMode }
  | {
      kind: "rejected";
      matched: MatchedLarkSubstituteMode | null;
      reason: string;
      recordOnRejection: boolean;
    };

export async function matchLarkSubstituteMode(
  input: MatchLarkSubstituteModeInput,
): Promise<MatchedLarkSubstituteMode | null> {
  const authorizedUser = input.authorizedUser;
  if (!authorizedUser?.openId) {
    input.onUnmatched?.("未找到授权替身用户（替身发送身份未配置或已失效）");
    return null;
  }
  const triggered = isLarkSubstituteMessageTriggered(authorizedUser.openId, input.event);
  if (!triggered) {
    const target = authorizedUser.name ? ` ${authorizedUser.name}` : "";
    input.onUnmatched?.(`群消息未 @ 替身账号（未提及授权用户${target}）`);
    return null;
  }
  const now = input.now ?? new Date();
  const python = input.python ?? evaluateLarkPythonPredicate;
  let unmatchedReason: string | null = null;
  for (const mode of input.modes) {
    const attempt = await attemptLarkSubstituteMode(input, mode, authorizedUser, now, python);
    if (attempt.kind === "matched") return attempt.matched;
    unmatchedReason ??= attempt.reason;
    if (attempt.recordOnRejection && attempt.matched) {
      await input.onRejected?.(attempt.matched, attempt.reason);
    }
  }
  if (unmatchedReason) input.onUnmatched?.(unmatchedReason);
  return null;
}

async function attemptLarkSubstituteMode(
  input: MatchLarkSubstituteModeInput,
  mode: LarkSubstituteMode,
  authorizedUser: MatchedLarkSubstituteMode["substituteUser"],
  now: Date,
  python: LarkPythonPredicate,
): Promise<SubstituteModeAttempt> {
  if (!eligibleMode(mode, input.botId)) {
    return {
      kind: "rejected",
      matched: null,
      reason: "替身模式已禁用或机器人不匹配",
      recordOnRejection: false,
    };
  }
  const trackProgress = mode.taskListScope !== undefined && mode.taskListScope !== "processed";
  const active = isLarkSubstituteModeActive(mode, now);
  if (!active && !trackProgress) {
    return {
      kind: "rejected",
      matched: null,
      reason: "当前不在替身有效处理时间段内",
      recordOnRejection: false,
    };
  }
  const audience = await evaluateLarkMessageAudienceRules(
    getLarkSubstituteRuleLists(mode),
    input.event,
    input.directory,
    input.appId,
    python,
    input.conversationContext,
    trackProgress,
  );
  if (skipAudience(audience.passes, trackProgress, audience.error)) {
    return {
      kind: "rejected",
      matched: null,
      reason: audience.failureReason ?? "群或用户规则未通过",
      recordOnRejection: false,
    };
  }
  const evaluation = await evaluateLarkMessageRuleConfig(mode, input.event, python);
  const message = resolveLarkMessageRuleDecision(evaluation);
  const recordOnRejection =
    Boolean(audience.error || evaluation.error) ||
    shouldRecordLarkWhitelistTask(mode.taskListScope, audience, evaluation);
  const matched: MatchedLarkSubstituteMode = {
    mode,
    substituteUser: authorizedUser,
    messageAllowRules: message.aiAllowRules,
    messageDenyRules: message.aiDenyRules,
    groupAllowRules: audience.groupAllowRules,
    groupDenyRules: audience.groupDenyRules,
    groupContext: getGroupContext(input.event, input.directory, input.appId),
    ...(recordOnRejection ? { recordOnRejection } : {}),
  };
  const reason = resolveSubstituteRuleRejectionReason({ active, audience, evaluation, message });
  if (reason) {
    return { kind: "rejected", matched, reason, recordOnRejection };
  }
  return { kind: "matched", matched };
}

function resolveSubstituteRuleRejectionReason(input: {
  active: boolean;
  audience: LarkAudienceRuleEvaluation;
  evaluation: LarkMessageRuleEvaluation;
  message: LarkMessageRuleDecision;
}): string | null {
  if (!input.active) return "不在处理时间范围内";
  if (input.audience.error) return `群/用户规则评估出错：${input.audience.error}`;
  if (input.evaluation.error) return `消息规则评估出错：${input.evaluation.error}`;
  if (!input.audience.passes) return input.audience.failureReason ?? "群/用户规则未通过";
  if (input.message.proceed) return null;
  if (input.evaluation.failureReason) return input.evaluation.failureReason;
  if (input.evaluation.staticDeny) return "命中消息拒绝规则（黑名单）";
  if (input.evaluation.allowExists && !input.evaluation.staticAllow) {
    return "未命中消息允许规则（白名单）";
  }
  return "消息规则未通过";
}
