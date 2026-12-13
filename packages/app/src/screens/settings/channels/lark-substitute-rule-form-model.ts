import type {
  LarkSubstituteAudienceConversationRule,
  LarkSubstituteAudienceRule,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteAudienceUserRule,
  LarkSubstituteMessageRule,
  LarkSubstituteMode,
  LarkSubstituteQuestionRule,
  LarkRuleTree,
} from "@getpaseo/protocol/messages";
import { LarkMessageRuleInputSchema } from "@getpaseo/protocol/messages";

export type LarkSubstituteConversationRuleType = LarkSubstituteAudienceConversationRule["type"];
export type LarkSubstituteUserRuleType = LarkSubstituteAudienceUserRule["type"];
export type LarkSubstituteMessageRuleType = LarkSubstituteMessageRule["type"];

export interface LarkSubstituteRuleFormLists {
  audienceAllowRuleGroups: LarkSubstituteAudienceRuleGroup[];
  audienceDenyRuleGroups: LarkSubstituteAudienceRuleGroup[];
  messageAllowlist: LarkSubstituteMessageRule[];
  messageDenylist: LarkSubstituteMessageRule[];
}

export function assertLarkMessageRuleInputSupported(
  lists: {
    messageAllowlist?: readonly LarkSubstituteMessageRule[];
    messageDenylist?: readonly LarkSubstituteMessageRule[];
    messageAllowTree?: LarkRuleTree | null;
    messageDenyTree?: LarkRuleTree | null;
  },
  supported: boolean,
): void {
  if (supported) return;
  function leaves(tree: LarkRuleTree | null): LarkSubstituteMessageRule[] {
    if (!tree) return [];
    if (tree.type !== "leaf") return tree.children.flatMap(leaves);
    return tree.scope === "message" ? [tree.rule as LarkSubstituteMessageRule] : [];
  }
  const rules = [
    ...(lists.messageAllowTree === undefined
      ? (lists.messageAllowlist ?? [])
      : leaves(lists.messageAllowTree)),
    ...(lists.messageDenyTree === undefined
      ? (lists.messageDenylist ?? [])
      : leaves(lists.messageDenyTree)),
  ];
  if (rules.some((rule) => rule.type !== "ai" && rule.input?.type === "raw_message")) {
    throw new Error("请更新 Paseo daemon 后再保存使用原始消息字段取值的规则。");
  }
}

let nextRuleSequence = 0;

function createRuleId(prefix: string): string {
  nextRuleSequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${nextRuleSequence.toString(36)}`;
}

function legacyAudienceRules(rules: LarkSubstituteMode["allowlist"]): LarkSubstituteAudienceRule[] {
  return rules.filter((rule): rule is LarkSubstituteAudienceRule => rule.type !== "question_type");
}

function legacyQuestionRules(rules: LarkSubstituteMode["allowlist"]): LarkSubstituteMessageRule[] {
  return rules.flatMap((rule) =>
    rule.type === "question_type"
      ? [{ id: rule.id, type: "ai" as const, description: rule.description }]
      : [],
  );
}

/** @deprecated Compatibility mapping for rules saved before message rules gained match types. */
export function questionRulesToMessageRules(
  rules: readonly LarkSubstituteQuestionRule[] | undefined,
): LarkSubstituteMessageRule[] | undefined {
  return rules?.map((rule) => ({
    id: rule.id,
    type: "ai" as const,
    description: rule.description,
  }));
}

function convertLegacyAudienceRule(
  rule: LarkSubstituteAudienceRule,
  listKind: "allow" | "deny",
): LarkSubstituteAudienceRuleGroup {
  if (rule.type === "user") {
    const userRule: LarkSubstituteAudienceUserRule = rule.openId
      ? {
          id: `${rule.id}-open-id`,
          type: "user_open_id",
          openId: rule.openId,
          name: rule.name,
          email: rule.email,
        }
      : {
          id: `${rule.id}-name`,
          type: "user_name",
          name: rule.name || rule.openId || "未知用户",
          openId: rule.openId,
          email: rule.email,
        };
    return {
      id: `legacy-${rule.id}`,
      conversationRules:
        listKind === "allow"
          ? [{ id: `${rule.id}-private`, type: "private" }]
          : [
              { id: `${rule.id}-private`, type: "private" },
              { id: `${rule.id}-all-groups`, type: "all_groups" },
            ],
      userRules: [userRule],
    };
  }
  if (rule.type === "all") {
    return {
      id: `legacy-${rule.id}`,
      conversationRules: [
        { id: `${rule.id}-private`, type: "private" },
        { id: `${rule.id}-all-groups`, type: "all_groups" },
      ],
      userRules: [{ id: `${rule.id}-all-senders`, type: "all" }],
    };
  }
  return {
    id: `legacy-${rule.id}`,
    conversationRules: [{ ...rule }],
    userRules: [{ id: `${rule.id}-all-senders`, type: "all" }],
  };
}

function convertLegacyAudienceRules(
  rules: LarkSubstituteAudienceRule[],
  listKind: "allow" | "deny",
): LarkSubstituteAudienceRuleGroup[] {
  return rules.map((rule) => convertLegacyAudienceRule(rule, listKind));
}

export function createSubstituteRuleFormLists(
  mode: LarkSubstituteMode | null | undefined,
): LarkSubstituteRuleFormLists {
  if (!mode) {
    return {
      audienceAllowRuleGroups: [],
      audienceDenyRuleGroups: [],
      messageAllowlist: [],
      messageDenylist: [],
    };
  }
  const legacyAllowlist = mode.audienceAllowlist ?? legacyAudienceRules(mode.allowlist);
  const legacyDenylist = mode.audienceDenylist ?? legacyAudienceRules(mode.denylist);
  return {
    // COMPAT(larkSubstituteAudienceRuleGroups): added in v0.7.0, remove after 2027-03-07.
    audienceAllowRuleGroups: migrateAudienceRuleGroups(
      mode.audienceAllowRuleGroups ?? convertLegacyAudienceRules(legacyAllowlist, "allow"),
    ),
    // COMPAT(larkSubstituteAudienceRuleGroups): added in v0.7.0, remove after 2027-03-07.
    audienceDenyRuleGroups: migrateAudienceRuleGroups(
      mode.audienceDenyRuleGroups ?? convertLegacyAudienceRules(legacyDenylist, "deny"),
    ),
    messageAllowlist: [
      ...(mode.messageAllowlist ??
        questionRulesToMessageRules(mode.questionAllowlist) ??
        legacyQuestionRules(mode.allowlist)),
    ],
    messageDenylist: [
      ...(mode.messageDenylist ??
        questionRulesToMessageRules(mode.questionDenylist) ??
        legacyQuestionRules(mode.denylist)),
    ],
  };
}

function migrateAudienceRuleGroups(
  groups: readonly LarkSubstituteAudienceRuleGroup[],
): LarkSubstituteAudienceRuleGroup[] {
  return groups.map((group) => ({
    ...group,
    conversationRules: [...group.conversationRules],
    userRules: group.userRules.map((rule) =>
      rule.type === "user_email" && rule.openId
        ? {
            id: rule.id,
            type: "user_open_id",
            openId: rule.openId,
            name: rule.name,
            email: rule.email,
          }
        : { ...rule },
    ),
  }));
}

export function createConversationRule(
  type: LarkSubstituteConversationRuleType = "group",
): LarkSubstituteAudienceConversationRule {
  const id = createRuleId("conversation");
  switch (type) {
    case "group":
      return { id, type, chatId: "", groupId: null, name: null };
    case "group_name_regex":
      return { id, type, pattern: "" };
    case "group_first_message_regex":
      return { id, type, pattern: "" };
    case "group_ai_category":
      return { id, type, description: "" };
    case "private":
    case "bot":
    case "all":
      return { id, type };
    case "all_groups":
      return { id, type };
    case "python":
      return { id, type, script: "" };
  }
}

export function createUserRule(
  type: LarkSubstituteUserRuleType = "all_users",
): LarkSubstituteAudienceUserRule {
  const id = createRuleId("user");
  switch (type) {
    case "all_users":
    case "all_bots":
    case "all":
      return { id, type };
    case "bot_app_id":
      return { id, type, appId: "" };
    case "bot_name":
      return { id, type, name: "" };
    case "user_name":
      return { id, type, name: "", openId: null, email: null };
    case "user_open_id":
      return { id, type, openId: "", name: null, email: null };
    case "user_email":
      return { id, type, email: "", openId: null, name: null };
    case "python":
      return { id, type, script: "" };
  }
}

export function createAudienceRuleGroup(): LarkSubstituteAudienceRuleGroup {
  return {
    id: createRuleId("audience-group"),
    conversationRules: [createConversationRule()],
    userRules: [createUserRule()],
  };
}

export function createMessageRule(
  type: LarkSubstituteMessageRuleType = "regex",
): LarkSubstituteMessageRule {
  const id = createRuleId("message");
  switch (type) {
    case "ai":
      return { id, type, description: "" };
    case "regex":
      return { id, type, pattern: "" };
    case "python":
      return { id, type, script: "" };
    case "equals":
    case "contains":
    case "not_contains":
    case "starts_with":
    case "ends_with":
      return { id, type, value: "" };
  }
}

function validateConversationPatternRule(
  rule: Extract<
    LarkSubstituteAudienceConversationRule,
    { type: "group_name_regex" | "group_first_message_regex" }
  >,
  location: string,
): LarkSubstituteAudienceConversationRule {
  const pattern = rule.pattern.trim();
  const label = rule.type === "group_name_regex" ? "群名称" : "群首条消息";
  if (!pattern) throw new Error(`${location}请输入${label}正则表达式`);
  try {
    RegExp(pattern, "u");
  } catch {
    throw new Error(`${location}的${label}正则表达式无效`);
  }
  return { ...rule, pattern };
}

export function validateConversationRule(
  rule: LarkSubstituteAudienceConversationRule,
  listLabel: string,
  groupIndex: number,
  ruleIndex: number,
): LarkSubstituteAudienceConversationRule {
  const location = `${listLabel}第 ${groupIndex + 1} 个名单的第一层第 ${ruleIndex + 1} 行`;
  switch (rule.type) {
    case "group":
      if (!rule.chatId.trim()) throw new Error(`${location}请选择群`);
      return {
        ...rule,
        chatId: rule.chatId.trim(),
        groupId: rule.groupId?.trim() || null,
        name: rule.name?.trim() || null,
      };
    case "group_name_regex":
    case "group_first_message_regex":
      return validateConversationPatternRule(rule, location);
    case "group_ai_category": {
      const description = rule.description.trim();
      if (!description) throw new Error(`${location}请输入群 AI 分类描述`);
      return { ...rule, description };
    }
    case "python": {
      const script = rule.script.trim();
      if (!script) throw new Error(`${location}请输入 Python 脚本`);
      return { ...rule, script };
    }
    case "private":
    case "bot":
    case "all":
    case "all_groups":
      return rule;
  }
}

export function validateUserRule(
  rule: LarkSubstituteAudienceUserRule,
  listLabel: string,
  groupIndex: number,
  ruleIndex: number,
): LarkSubstituteAudienceUserRule {
  const location = `${listLabel}第 ${groupIndex + 1} 个名单的第二层第 ${ruleIndex + 1} 行`;
  if (rule.type === "all_users" || rule.type === "all_bots" || rule.type === "all") return rule;
  if (rule.type === "python") {
    const script = rule.script.trim();
    if (!script) throw new Error(`${location}请输入 Python 脚本`);
    return { ...rule, script };
  }
  if (rule.type === "bot_app_id") {
    const appId = rule.appId.trim();
    if (!appId) throw new Error(`${location}请输入机器人 app_id`);
    return { ...rule, appId };
  }
  if (rule.type === "bot_name") {
    const name = rule.name.trim();
    if (!name) throw new Error(`${location}请输入机器人名称`);
    return { ...rule, name };
  }
  return validateUserIdentityRule(rule, location);
}

function validateUserIdentityRule(
  rule: Extract<
    LarkSubstituteAudienceUserRule,
    { type: "user_name" | "user_email" | "user_open_id" }
  >,
  location: string,
): LarkSubstituteAudienceUserRule {
  if (rule.type === "user_name") {
    const name = rule.name.trim();
    if (!name) throw new Error(`${location}请输入用户名称`);
    return {
      ...rule,
      name,
      openId: rule.openId?.trim() || null,
      email: rule.email?.trim() || null,
    };
  }
  if (rule.type === "user_email") {
    const email = rule.email.trim().toLocaleLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(email)) {
      throw new Error(`${location}请输入有效的用户邮箱`);
    }
    return {
      ...rule,
      email,
      openId: rule.openId?.trim() || null,
      name: rule.name?.trim() || null,
    };
  }
  const openId = rule.openId.trim();
  if (!openId) throw new Error(`${location}请选择用户或输入用户 open_id`);
  return {
    ...rule,
    openId,
    name: rule.name?.trim() || null,
    email: rule.email?.trim() || null,
  };
}

function validateAudienceRuleGroups(
  groups: readonly LarkSubstituteAudienceRuleGroup[],
  listLabel: string,
): LarkSubstituteAudienceRuleGroup[] {
  return groups.map((group, groupIndex) => {
    if (group.conversationRules.length === 0) {
      throw new Error(`${listLabel}第 ${groupIndex + 1} 个名单至少需要一条第一层规则`);
    }
    if (group.userRules.length === 0) {
      throw new Error(`${listLabel}第 ${groupIndex + 1} 个名单至少需要一条第二层规则`);
    }
    return {
      ...group,
      conversationRules: group.conversationRules.map((rule, ruleIndex) =>
        validateConversationRule(rule, listLabel, groupIndex, ruleIndex),
      ),
      userRules: group.userRules.map((rule, ruleIndex) =>
        validateUserRule(rule, listLabel, groupIndex, ruleIndex),
      ),
    };
  });
}

export function validateMessageRules(
  rules: readonly LarkSubstituteMessageRule[],
  listLabel: string,
): LarkSubstituteMessageRule[] {
  return rules.map((rule, index) => {
    const location = `${listLabel}第 ${index + 1} 行`;
    if (rule.type === "ai") {
      const description = rule.description.trim();
      if (!description) throw new Error(`${location}请输入 AI 描述`);
      return { ...rule, description };
    }
    if (rule.input) {
      const parsed = LarkMessageRuleInputSchema.safeParse(rule.input);
      if (!parsed.success) {
        throw new Error(
          `${location}请输入有效的取值路径，例如 message.content、message_content.text 或 message_text`,
        );
      }
      rule = { ...rule, input: parsed.data };
    }
    if (rule.type === "regex") {
      const pattern = rule.pattern.trim();
      if (!pattern) throw new Error(`${location}请输入正则表达式`);
      try {
        RegExp(pattern, "u");
      } catch {
        throw new Error(`${location}的正则表达式无效`);
      }
      return { ...rule, pattern };
    }
    if (rule.type === "python") {
      const script = rule.script.trim();
      if (!script) throw new Error(`${location}请输入 Python 脚本`);
      return { ...rule, script };
    }
    const value = rule.value.trim();
    if (!value) throw new Error(`${location}请输入匹配内容`);
    return { ...rule, value };
  });
}

export function validateSubstituteRuleFormLists(
  lists: LarkSubstituteRuleFormLists,
): LarkSubstituteRuleFormLists {
  return {
    audienceAllowRuleGroups: validateAudienceRuleGroups(
      lists.audienceAllowRuleGroups,
      "用户/群白名单",
    ),
    audienceDenyRuleGroups: validateAudienceRuleGroups(
      lists.audienceDenyRuleGroups,
      "用户/群黑名单",
    ),
    messageAllowlist: validateMessageRules(lists.messageAllowlist, "消息白名单"),
    messageDenylist: validateMessageRules(lists.messageDenylist, "消息黑名单"),
  };
}
