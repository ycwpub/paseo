import type { LarkDirectory, LarkSubstituteMode } from "@getpaseo/protocol/messages";
import {
  evaluateLarkMessageAudienceRules,
  isLarkMessageActiveTime,
} from "./lark-message-rule-matcher.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { getLarkSubstituteRuleLists } from "./lark-substitute-rule-lists.js";

export interface MatchedLarkSubstituteMode {
  mode: LarkSubstituteMode;
  substituteUser: { openId: string; name: string | null; email: string | null };
  questionAllowRules: string[];
  questionDenyRules: string[];
  groupAllowRules: string[];
  groupDenyRules: string[];
  groupContext: { chatId: string; name: string | null } | null;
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

export function matchLarkSubstituteMode(input: {
  modes: readonly LarkSubstituteMode[];
  botId: string;
  appId: string | null;
  event: NormalizedLarkMessageEvent;
  directory: LarkDirectory | null;
  authorizedUser: MatchedLarkSubstituteMode["substituteUser"] | null;
  now?: Date;
}): MatchedLarkSubstituteMode | null {
  if (!input.authorizedUser?.openId) return null;
  const now = input.now ?? new Date();
  const triggered = modeIsTriggered(input.authorizedUser.openId, input.event);
  for (const mode of input.modes) {
    const ruleLists = getLarkSubstituteRuleLists(mode);
    const audience = evaluateLarkMessageAudienceRules(
      ruleLists,
      input.event,
      input.directory,
      input.appId,
    );
    if (
      !mode.enabled ||
      mode.botId !== input.botId ||
      !triggered ||
      !isLarkSubstituteModeActive(mode, now) ||
      !audience.passes
    )
      continue;
    return {
      mode,
      substituteUser: input.authorizedUser,
      questionAllowRules: ruleLists.questionAllowlist.map((rule) => rule.description),
      questionDenyRules: ruleLists.questionDenylist.map((rule) => rule.description),
      groupAllowRules: audience.groupAllowRules,
      groupDenyRules: audience.groupDenyRules,
      groupContext: getGroupContext(input.event, input.directory, input.appId),
    };
  }
  return null;
}
