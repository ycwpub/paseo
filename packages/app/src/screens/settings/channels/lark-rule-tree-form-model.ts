import type {
  LarkRuleTree,
  LarkSubstituteAudienceRuleGroup,
  LarkSubstituteMessageRule,
} from "@getpaseo/protocol/messages";
import {
  LarkSubstituteAudienceConversationRuleSchema,
  LarkSubstituteAudienceUserRuleSchema,
  LarkSubstituteMessageRuleSchema,
  getLarkAudienceRuleTree,
  getLarkMessageRuleTree,
} from "@getpaseo/protocol/messages";
import {
  createConversationRule,
  createMessageRule,
  createUserRule,
  validateConversationRule,
  validateUserRule,
  validateMessageRules,
} from "./lark-substitute-rule-form-model";

export interface LarkRuleFormTrees {
  audienceAllowTree?: LarkRuleTree | null;
  audienceDenyTree?: LarkRuleTree | null;
  messageAllowTree?: LarkRuleTree | null;
  messageDenyTree?: LarkRuleTree | null;
}

export interface LarkRuleFormFields extends LarkRuleFormTrees {
  audienceAllowRuleGroups?: readonly LarkSubstituteAudienceRuleGroup[];
  audienceDenyRuleGroups?: readonly LarkSubstituteAudienceRuleGroup[];
  messageAllowlist?: readonly LarkSubstituteMessageRule[];
  messageDenylist?: readonly LarkSubstituteMessageRule[];
}

export const LARK_RULE_TREE_FORM_MAX_DEPTH = 8;
export const LARK_RULE_TREE_FORM_MAX_NODES = 128;

export function createLarkRuleTreeNode(
  type: LarkRuleTree["type"],
  scope: "conversation" | "user" | "message",
): LarkRuleTree {
  if (type !== "leaf") {
    return { id: createMessageRule().id, type, children: [] };
  }
  if (scope === "conversation") {
    const rule = createConversationRule("python");
    return {
      id: rule.id,
      type: "leaf",
      scope,
      rule: { ...rule, type: "python", script: "result = False" },
    };
  }
  if (scope === "user") {
    const rule = createUserRule("python");
    return {
      id: rule.id,
      type: "leaf",
      scope,
      rule: { ...rule, type: "python", script: "result = False" },
    };
  }
  const rule = createMessageRule("python");
  return {
    id: rule.id,
    type: "leaf",
    scope,
    rule: { ...rule, type: "python", script: "result = False" },
  };
}

export function resolveLarkRuleFormTrees(fields: LarkRuleFormFields): Required<LarkRuleFormTrees> {
  // COMPAT(larkRuleTree): added in v0.19.2, remove after 2027-06-11.
  return {
    audienceAllowTree: getLarkAudienceRuleTree(fields, "allow"),
    audienceDenyTree: getLarkAudienceRuleTree(fields, "deny"),
    messageAllowTree: getLarkMessageRuleTree(fields, "allow"),
    messageDenyTree: getLarkMessageRuleTree(fields, "deny"),
  };
}

function validateTree(
  tree: LarkRuleTree | null,
  stage: "audience" | "message",
  label: string,
): LarkRuleTree | null {
  if (tree === null) return null;
  const ids = new Set<string>();
  let count = 0;
  function visit(node: LarkRuleTree, depth: number): LarkRuleTree {
    if (depth > LARK_RULE_TREE_FORM_MAX_DEPTH)
      throw new Error(`${label}最多嵌套 ${LARK_RULE_TREE_FORM_MAX_DEPTH} 层`);
    if (++count > LARK_RULE_TREE_FORM_MAX_NODES)
      throw new Error(`${label}最多包含 ${LARK_RULE_TREE_FORM_MAX_NODES} 条条件`);
    if (!node.id?.trim()) throw new Error(`${label}条件标识不能为空`);
    if (ids.has(node.id)) throw new Error(`${label}有重复的条件标识，请删除重复条件后重试`);
    ids.add(node.id);
    if (node.type === "and" || node.type === "or") {
      if (!node.children?.length) throw new Error(`${label}的“或/且”至少需要一个子条件`);
      return {
        id: node.id,
        type: node.type,
        children: node.children.map((child) => visit(child, depth + 1)),
      };
    }
    if (node.type !== "leaf") throw new Error(`${label}条件类型无效`);
    if (
      stage === "message"
        ? node.scope !== "message"
        : node.scope !== "conversation" && node.scope !== "user"
    ) {
      throw new Error(`${label}条件范围不匹配`);
    }
    if (node.scope === "conversation") {
      const parsed = LarkSubstituteAudienceConversationRuleSchema.safeParse(node.rule);
      if (!parsed.success) throw new Error(`${label}会话条件范围或内容无效`);
      return {
        ...node,
        scope: "conversation",
        rule: validateConversationRule(parsed.data, label, 0, 0),
      };
    }
    if (node.scope === "user") {
      const parsed = LarkSubstituteAudienceUserRuleSchema.safeParse(node.rule);
      if (!parsed.success) throw new Error(`${label}用户条件范围或内容无效`);
      return { ...node, scope: "user", rule: validateUserRule(parsed.data, label, 0, 0) };
    }
    const parsed = LarkSubstituteMessageRuleSchema.safeParse(node.rule);
    if (!parsed.success) throw new Error(`${label}消息条件范围或匹配内容无效`);
    return { ...node, scope: "message", rule: validateMessageRules([parsed.data], label)[0]! };
  }
  return visit(tree, 1);
}

function countTreeNodes(tree: LarkRuleTree): number {
  if (tree.type === "leaf") return 1;
  return 1 + tree.children.reduce((count, child) => count + countTreeNodes(child), 0);
}

export function validateLarkRuleFormTrees(fields: LarkRuleFormFields): LarkRuleFormTrees {
  const trees = resolveLarkRuleFormTrees(fields);
  const validated: LarkRuleFormTrees = {};
  const entries: [keyof LarkRuleFormTrees, "audience" | "message", string][] = [
    ["audienceAllowTree", "audience", "用户/群白名单"],
    ["audienceDenyTree", "audience", "用户/群黑名单"],
    ["messageAllowTree", "message", "消息白名单"],
    ["messageDenyTree", "message", "消息黑名单"],
  ];
  for (const [field, stage, label] of entries) {
    const tree = trees[field];
    // Preserve untouched legacy lists when migration alone would exceed the authored-tree limit.
    // Both save builders still validate those legacy predicates before calling this helper.
    if (fields[field] === undefined && tree && countTreeNodes(tree) > LARK_RULE_TREE_FORM_MAX_NODES)
      continue;
    validated[field] = validateTree(tree, stage, label);
  }
  return validated;
}

export function larkRuleFormRequiresAgent(fields: LarkRuleFormFields): boolean {
  function hasAI(node: LarkRuleTree | null): boolean {
    if (!node) return false;
    if (node.type !== "leaf") return node.children.some(hasAI);
    return node.rule.type === "ai" || node.rule.type === "group_ai_category";
  }
  return Object.values(resolveLarkRuleFormTrees(fields)).some(hasAI);
}
