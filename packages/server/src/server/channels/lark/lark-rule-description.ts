import type {
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteAudienceUserRule,
  LarkSubstituteMessageRule,
} from "@getpaseo/protocol/messages";

const MAX_LABEL_LENGTH = 60;
const MAX_SUMMARY_ITEMS = 3;

function truncate(value: string, maxLength = MAX_LABEL_LENGTH): string {
  const singleLine = value.replace(/\s+/gu, " ").trim();
  return singleLine.length > maxLength
    ? `${singleLine.slice(0, Math.max(1, maxLength - 1))}…`
    : singleLine;
}

function messageInputSuffix(rule: LarkSubstituteMessageRule): string {
  if (rule.type === "ai" || !rule.input || rule.input.type === "message_text") return "";
  return `（取值 ${truncate(rule.input.path)}）`;
}

export function describeLarkMessageRule(rule: LarkSubstituteMessageRule): string {
  switch (rule.type) {
    case "ai":
      return `AI 语义「${truncate(rule.description)}」`;
    case "regex":
      return `正则 /${truncate(rule.pattern)}/${messageInputSuffix(rule)}`;
    case "python":
      return `Python 脚本（${truncate(rule.script, 30)}）${messageInputSuffix(rule)}`;
    case "equals":
      return `完全相等「${truncate(rule.value)}」${messageInputSuffix(rule)}`;
    case "contains":
      return `包含「${truncate(rule.value)}」${messageInputSuffix(rule)}`;
    case "not_contains":
      return `不包含「${truncate(rule.value)}」${messageInputSuffix(rule)}`;
    case "starts_with":
      return `固定开头「${truncate(rule.value)}」${messageInputSuffix(rule)}`;
    case "ends_with":
      return `固定结尾「${truncate(rule.value)}」${messageInputSuffix(rule)}`;
  }
}

export function describeLarkConversationRule(rule: LarkSubstituteAudienceConversationRule): string {
  switch (rule.type) {
    case "group":
      return `群「${truncate(rule.name?.trim() || rule.chatId)}」`;
    case "group_ai_category":
      return `群 AI 分类「${truncate(rule.description)}」`;
    case "group_name_regex":
      return `群名称正则 /${truncate(rule.pattern)}/`;
    case "group_first_message_regex":
      return `群首条消息正则 /${truncate(rule.pattern)}/`;
    case "private":
      return "私聊";
    case "bot":
      return "机器人消息";
    case "all_groups":
      return "全部群";
    case "all":
      return "全部会话";
    case "python":
      return `Python 脚本（${truncate(rule.script, 30)}）`;
  }
}

export function describeLarkUserRule(rule: LarkSubstituteAudienceUserRule): string {
  switch (rule.type) {
    case "all_users":
      return "全部用户";
    case "all_bots":
      return "全部机器人";
    case "all":
      return "全部发送者";
    case "bot_app_id":
      return `机器人 app_id ${truncate(rule.appId)}`;
    case "bot_name":
      return `机器人「${truncate(rule.name)}」`;
    case "user_name":
      return `用户「${truncate(rule.name)}」`;
    case "user_open_id": {
      const name = rule.name?.trim();
      return `用户 ${truncate(name ? `${name}（${rule.openId}）` : rule.openId)}`;
    }
    case "user_email":
      return `用户邮箱 ${truncate(rule.email)}`;
    case "python":
      return `Python 脚本（${truncate(rule.script, 30)}）`;
  }
}

export function summarizeRuleLabels(
  labels: readonly string[],
  maxItems = MAX_SUMMARY_ITEMS,
): string {
  const unique = [...new Set(labels.filter((label) => label.trim().length > 0))];
  if (unique.length <= maxItems) return unique.join("、");
  return `${unique.slice(0, maxItems).join("、")} 等 ${unique.length} 条`;
}

export function describeLarkAudienceRuleGroup(group: LarkSubstituteAudienceRuleGroup): string {
  const conversation = summarizeRuleLabels(
    group.conversationRules.map(describeLarkConversationRule),
    2,
  );
  const user = summarizeRuleLabels(group.userRules.map(describeLarkUserRule), 2);
  return `${conversation} + ${user}`;
}
