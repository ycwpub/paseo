import type { LarkRuleTree } from "@getpaseo/protocol/channel/lark/rule-tree";
import type { LarkAvailableChat } from "./user-session/protocol/client.js";

// Unknown metadata must retain the chat; full message rules still run on admission.
function metadataMatch(tree: LarkRuleTree, chat: LarkAvailableChat): boolean | null {
  if (tree.type !== "leaf") {
    const values = new Set(tree.children.map((node) => metadataMatch(node, chat)));
    const decisive = tree.type === "or";
    if (values.has(decisive)) return decisive;
    return values.has(null) ? null : !decisive;
  }
  if (tree.scope === "user") {
    if (chat.type !== 1 || !chat.counterpartId) return null;
    const rule = tree.rule;
    if (
      (rule.type === "user_name" || rule.type === "user_email" || rule.type === "user_open_id") &&
      rule.openId
    )
      return chat.counterpartId === rule.openId;
    return null;
  }
  if (tree.scope !== "conversation") return null;
  return conversationMatch(tree.rule, chat);
}

function conversationMatch(
  rule: Extract<LarkRuleTree, { type: "leaf"; scope: "conversation" }>["rule"],
  chat: LarkAvailableChat,
): boolean | null {
  switch (rule.type) {
    case "all":
      return true;
    case "private":
      return chat.type === 1;
    case "all_groups":
      return chat.type !== 1;
    case "group":
      if (chat.type === 1) return false;
      if (chat.id === rule.chatId) return true;
      return rule.groupId ? null : false;
    case "group_name_regex":
      if (chat.type === 1) return false;
      if (!chat.name) return null;
      try {
        return new RegExp(rule.pattern, "u").test(chat.name);
      } catch {
        return null;
      }
    default:
      return null;
  }
}

export function personalScanChatMayMatch(
  allow: LarkRuleTree | null,
  deny: LarkRuleTree | null,
  chat: LarkAvailableChat,
): boolean {
  return (
    allow !== null &&
    metadataMatch(allow, chat) !== false &&
    (!deny || metadataMatch(deny, chat) !== true)
  );
}
