import type {
  LarkGroupMessageProcessor,
  LarkGroupMessageProcessorSenderKind,
  LarkDirectory,
  LarkSubstituteAudienceConversationRule,
} from "@getpaseo/protocol/messages";
import { getLarkAudienceRuleTree } from "@getpaseo/protocol/messages";
import { larkRuleTreeMayMatchChat } from "./lark-rule-tree.js";

import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import {
  evaluateLarkMessageAudienceRules,
  evaluateLarkMessageRuleConfig,
  isLarkMessageActiveTime,
  resolveLarkMessageRuleDecision,
  type LarkPythonPredicate,
} from "./lark-message-rule-matcher.js";
import { evaluateLarkPythonMessagePredicate as evaluateLarkPythonPredicate } from "./lark-python-message-predicate.js";
import {
  getLarkMessageRejectionReason,
  shouldRecordLarkWhitelistTask,
} from "./lark-task-list-scope.js";

export function resolveLarkGroupMessageProcessorSenderKind(
  event: NormalizedLarkMessageEvent,
): LarkGroupMessageProcessorSenderKind {
  const senderType = event.senderType?.trim().toLowerCase();
  if (senderType === "app") return "app";
  if (senderType === "bot") return "bot";
  return "human";
}

export function getLarkGroupMessageProcessorAudience(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  chatName: string | null;
  directory?: LarkDirectory | null;
  appId?: string | null;
  python?: LarkPythonPredicate;
  trackWhitelistProgress?: boolean;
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
      audienceAllowTree: processor.audienceAllowTree,
      audienceDenyTree: processor.audienceDenyTree,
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
    input.python ?? evaluateLarkPythonPredicate,
    undefined,
    input.trackWhitelistProgress,
  );
}

function isBotMessage(event: NormalizedLarkMessageEvent): boolean {
  const senderType = event.senderType?.trim().toLowerCase();
  return senderType === "app" || senderType === "bot";
}

function excludesGroupMessage(
  processor: LarkGroupMessageProcessor,
  event: NormalizedLarkMessageEvent,
): boolean {
  return (
    !processor.enabled ||
    event.chatType?.trim().toLowerCase() === "p2p" ||
    (isBotMessage(event) &&
      processor.audienceAllowRuleGroups === undefined &&
      processor.audienceAllowTree === undefined)
  );
}

export async function evaluateLarkGroupMessageProcessor(input: {
  processor: LarkGroupMessageProcessor;
  event: NormalizedLarkMessageEvent;
  chatName: string | null;
  directory?: LarkDirectory | null;
  appId?: string | null;
  now?: Date;
  python?: LarkPythonPredicate;
}): Promise<{ proceed: boolean; recordRejected: boolean; reason: string | null }> {
  if (excludesGroupMessage(input.processor, input.event)) {
    return { proceed: false, recordRejected: false, reason: null };
  }
  const trackWhitelistProgress =
    input.processor.taskListScope !== undefined && input.processor.taskListScope !== "processed";
  const active = isLarkMessageActiveTime(
    input.processor.activeTimeRanges ?? [],
    input.now ?? new Date(),
  );
  if (!active && !trackWhitelistProgress)
    return { proceed: false, recordRejected: false, reason: null };
  const audience = await getLarkGroupMessageProcessorAudience({ ...input, trackWhitelistProgress });
  if (!audience.passes && !trackWhitelistProgress && !audience.error)
    return { proceed: false, recordRejected: false, reason: null };
  const evaluation = await evaluateLarkMessageRuleConfig(
    input.processor,
    input.event,
    input.python ?? evaluateLarkPythonPredicate,
  );
  const decision = resolveLarkMessageRuleDecision(evaluation);
  const reason =
    audience.error ??
    evaluation.error ??
    getLarkMessageRejectionReason({
      active,
      audiencePasses: audience.passes,
      audienceFailureReason: audience.failureReason,
      messagePasses: decision.proceed,
      messageFailureReason: evaluation.failureReason,
    });
  return {
    proceed: reason === null,
    recordRejected:
      reason !== null &&
      (Boolean(audience.error || evaluation.error) ||
        shouldRecordLarkWhitelistTask(input.processor.taskListScope, audience, evaluation)),
    reason,
  };
}

export async function matchLarkGroupMessageProcessor(
  input: Parameters<typeof evaluateLarkGroupMessageProcessor>[0],
): Promise<boolean> {
  return (await evaluateLarkGroupMessageProcessor(input)).proceed;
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
  if (processor.audienceAllowTree !== undefined || processor.audienceDenyTree !== undefined) {
    const allow = getLarkAudienceRuleTree(processor, "allow");
    // Tree denies may depend on sender/message/AI; do not exclude candidates by them.
    return chats.filter((chat) => larkRuleTreeMayMatchChat(allow, chat));
  }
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
    if (processor.taskListScope && processor.taskListScope !== "processed") return true;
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
