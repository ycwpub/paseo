import type {
  LarkDirectoryChat,
  LarkSubstituteMode,
  LarkRuleTree,
} from "@getpaseo/protocol/messages";
import { getLarkRuleTreeChatIds } from "@getpaseo/protocol/channel/lark/trigger-rules";
import { larkRuleTreeMayMatchChat } from "./lark-rule-tree.js";
import { hasGroupSubstituteAudienceAllowlist } from "./lark-substitute-audience-policy.js";
import {
  getLarkSubstituteConversationRules,
  getLarkSubstituteRuleLists,
} from "./lark-substitute-rule-lists.js";

export interface LarkSubstituteGroupScanChat {
  chatId: string;
  name: string | null;
}

function matchesRegex(name: string, pattern: string): boolean {
  try {
    return new RegExp(pattern, "u").test(name);
  } catch {
    return false;
  }
}

function selectTreeGroupScanChats(
  tree: LarkRuleTree | null,
  appId: string | null | undefined,
  directoryChats: readonly LarkDirectoryChat[],
): LarkSubstituteGroupScanChat[] {
  const selected = new Map<string, LarkSubstituteGroupScanChat>();
  const pending = tree ? [tree] : [];
  while (pending.length) {
    const node = pending.pop()!;
    if (node.type !== "leaf") {
      pending.push(...node.children);
      continue;
    }
    if (node.scope !== "conversation") continue;
    const candidates =
      node.rule.type === "group"
        ? [{ chatId: node.rule.chatId, name: node.rule.name }]
        : (getLarkRuleTreeChatIds(node) ?? []).map((chatId) => ({ chatId, name: null }));
    for (const chat of candidates) {
      if (!larkRuleTreeMayMatchChat(tree, chat)) continue;
      selected.set(chat.chatId, chat);
    }
  }
  for (const chat of directoryChats) {
    if (chat.appId === appId && larkRuleTreeMayMatchChat(tree, chat))
      selected.set(chat.chatId, { chatId: chat.chatId, name: chat.name });
  }
  return [...selected.values()];
}

export function selectLarkSubstituteGroupScanChats(
  mode: LarkSubstituteMode,
  appId: string | null | undefined,
  directoryChats: readonly LarkDirectoryChat[],
): LarkSubstituteGroupScanChat[] {
  if (!hasGroupSubstituteAudienceAllowlist(mode)) return [];
  if (mode.audienceAllowTree !== undefined)
    return selectTreeGroupScanChats(mode.audienceAllowTree, appId, directoryChats);
  const selected = new Map<string, LarkSubstituteGroupScanChat>();
  const groups = getLarkSubstituteRuleLists(mode).audienceAllowRuleGroups;
  const rules = getLarkSubstituteConversationRules(groups);
  for (const rule of rules) {
    if (rule.type === "group") {
      selected.set(rule.chatId, { chatId: rule.chatId, name: rule.name });
    }
  }
  if (!appId) return [...selected.values()];

  const includeEveryKnownChat = rules.some(
    (rule) =>
      rule.type === "all_groups" ||
      rule.type === "group_ai_category" ||
      rule.type === "bot" ||
      rule.type === "all",
  );
  const regexRules = rules.filter((rule) => rule.type === "group_name_regex");
  for (const chat of directoryChats) {
    if (chat.appId !== appId) continue;
    if (includeEveryKnownChat || regexRules.some((rule) => matchesRegex(chat.name, rule.pattern))) {
      selected.set(chat.chatId, { chatId: chat.chatId, name: chat.name });
    }
  }
  return [...selected.values()];
}
