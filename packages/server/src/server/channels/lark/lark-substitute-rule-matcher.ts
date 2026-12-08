import type { LarkDirectory, LarkSubstituteMode } from "@getpaseo/protocol/messages";
import {
  evaluateLarkMessageAudienceRules,
  evaluateLarkMessageRules,
  isLarkMessageActiveTime,
  resolveLarkMessageRuleDecision,
  type LarkConversationRuleContext,
  type LarkPythonPredicate,
} from "./lark-message-rule-matcher.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { evaluateLarkPythonMessagePredicate as evaluateLarkPythonPredicate } from "./lark-python-message-predicate.js";
import { getLarkSubstituteRuleLists } from "./lark-substitute-rule-lists.js";
import {
  getLarkMessageRejectionReason,
  shouldRecordLarkWhitelistTask,
} from "./lark-task-list-scope.js";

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

function modeIsTriggered(authorizedUserOpenId: string, event: NormalizedLarkMessageEvent): boolean {
  const isGroup = event.chatType?.toLowerCase() !== "p2p";
  const senderType = event.senderType?.trim().toLocaleLowerCase();
  const isBot = senderType === "app" || senderType === "bot";
  if (!isGroup && !isBot) return true;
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

export async function matchLarkSubstituteMode(input: {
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
}): Promise<MatchedLarkSubstituteMode | null> {
  if (!input.authorizedUser?.openId) return null;
  const now = input.now ?? new Date();
  const triggered = modeIsTriggered(input.authorizedUser.openId, input.event);
  const python = input.python ?? evaluateLarkPythonPredicate;
  for (const mode of input.modes) {
    if (!mode.enabled || mode.botId !== input.botId) continue;
    const trackProgress = mode.taskListScope !== undefined && mode.taskListScope !== "processed";
    const active = isLarkSubstituteModeActive(mode, now);
    if ((!triggered || !active) && !trackProgress) continue;
    const ruleLists = getLarkSubstituteRuleLists(mode);
    const audience = await evaluateLarkMessageAudienceRules(
      ruleLists,
      input.event,
      input.directory,
      input.appId,
      python,
      input.conversationContext,
      trackProgress,
    );
    if (!audience.passes && !trackProgress) continue;
    const evaluation = await evaluateLarkMessageRules(
      ruleLists.messageAllowlist,
      ruleLists.messageDenylist,
      input.event.text,
      python,
      input.event.rawMessage,
    );
    const message = resolveLarkMessageRuleDecision(evaluation);
    const recordOnRejection = shouldRecordLarkWhitelistTask(
      mode.taskListScope,
      audience,
      evaluation,
    );
    const matched: MatchedLarkSubstituteMode = {
      mode,
      substituteUser: input.authorizedUser,
      messageAllowRules: message.aiAllowRules,
      messageDenyRules: message.aiDenyRules,
      groupAllowRules: audience.groupAllowRules,
      groupDenyRules: audience.groupDenyRules,
      groupContext: getGroupContext(input.event, input.directory, input.appId),
      ...(recordOnRejection ? { recordOnRejection } : {}),
    };
    const reason = getLarkMessageRejectionReason({
      triggered,
      active,
      audiencePasses: audience.passes,
      messagePasses: message.proceed,
    });
    if (reason) {
      if (recordOnRejection) await input.onRejected?.(matched, reason);
      continue;
    }
    return matched;
  }
  return null;
}
