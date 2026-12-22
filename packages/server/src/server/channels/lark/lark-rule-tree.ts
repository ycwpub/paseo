import {
  LarkRuleTreeSchema,
  type LarkRuleTree,
  type LarkDirectory,
} from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { getLarkRuleTreeChatIds } from "@getpaseo/protocol/channel/lark/trigger-rules";
import {
  matchesConversationRule,
  matchesUserRule,
  testStaticMessageRule,
  type LarkPythonPredicate,
  type LarkConversationRuleContext,
} from "./lark-message-rule-matcher.js";
import {
  evaluateLarkPythonMessagePredicate,
  type LarkPythonMessagePredicateOptions,
} from "./lark-python-message-predicate.js";
import {
  describeLarkConversationRule,
  describeLarkMessageRule,
  describeLarkUserRule,
} from "./lark-rule-description.js";

export type LarkRuleTreeResult =
  | boolean
  | { type: "ai"; id: string; scope: "conversation" | "message"; description: string }
  | { type: "and" | "or"; children: Exclude<LarkRuleTreeResult, boolean>[] };

interface TreeContext {
  event: NormalizedLarkMessageEvent;
  directory?: LarkDirectory | null;
  appId?: string | null;
  conversationContext?: LarkConversationRuleContext;
  python?: LarkPythonPredicate;
  pythonOptions?: LarkPythonMessagePredicateOptions;
  ai?: (description: string, scope: "conversation" | "message") => Promise<boolean>;
  conversationOnly?: boolean;
  onLeafResult?: (node: Extract<LarkRuleTree, { type: "leaf" }>, result: boolean | "ai") => void;
}

function combine(type: "and" | "or", children: LarkRuleTreeResult[]): LarkRuleTreeResult {
  if (type === "and" && children.includes(false)) return false;
  if (type === "or" && children.includes(true)) return true;
  const pending = children.filter(
    (child): child is Exclude<LarkRuleTreeResult, boolean> => typeof child !== "boolean",
  );
  if (!pending.length) return type === "and";
  return pending.length === 1 ? pending[0]! : { type, children: pending };
}

export async function evaluateLarkRuleTree(
  tree: LarkRuleTree,
  context: TreeContext,
): Promise<LarkRuleTreeResult> {
  tree = LarkRuleTreeSchema.parse(tree);
  const python: LarkPythonPredicate = async (script, value, options) => {
    const result = await (context.python ?? evaluateLarkPythonMessagePredicate)(script, value, {
      ...context.pythonOptions,
      ...options,
      throwOnError: true,
    });
    if (typeof result !== "boolean") throw new Error("Python rule returned a non-boolean");
    return result;
  };
  const evaluatePythonLeaf = (script: string, scope: "conversation" | "user") =>
    python(script, scope === "conversation" ? context.event.chatId : (context.event.openId ?? ""), {
      message: context.event.rawMessage,
      messageText: context.event.text,
    });
  const evaluateLeaf = async (
    node: Extract<LarkRuleTree, { type: "leaf" }>,
  ): Promise<LarkRuleTreeResult> => {
    const { event } = context;
    if ("pattern" in node.rule) RegExp(node.rule.pattern, "u");
    if (node.scope !== "message" && node.rule.type === "python") {
      return await evaluatePythonLeaf(node.rule.script, node.scope);
    }
    if (node.scope === "message") {
      if (node.rule.type !== "ai")
        return await testStaticMessageRule(node.rule, event.text, python, event.rawMessage);
      return { type: "ai", id: node.id, scope: "message", description: node.rule.description };
    }
    if (node.scope === "user")
      return await matchesUserRule(
        node.rule,
        event,
        context.directory ?? null,
        context.appId ?? null,
        python,
      );
    if (node.rule.type === "group_ai_category") {
      if (event.chatType?.toLowerCase() === "p2p") return false;
      return {
        type: "ai",
        id: node.id,
        scope: "conversation",
        description: node.rule.description,
      };
    }
    return await matchesConversationRule(
      node.rule,
      event,
      context.directory ?? null,
      context.appId ?? null,
      python,
      context.conversationContext,
    );
  };
  const evaluate = async (node: LarkRuleTree): Promise<LarkRuleTreeResult> => {
    try {
      if (node.type !== "leaf") {
        const children: LarkRuleTreeResult[] = [];
        // Evaluate all static branches: a failed deny expression is not a non-match.
        for (const child of node.children) children.push(await evaluate(child));
        return combine(node.type, children);
      }
      if (context.conversationOnly && node.scope === "user") return true;
      const result = await evaluateLeaf(node);
      context.onLeafResult?.(node, typeof result === "boolean" ? result : "ai");
      return result;
    } catch (error) {
      throw new Error(
        `Rule tree node ${node.id}: ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  };
  const result = await evaluate(tree);
  const resolveAI = async (pending: Exclude<LarkRuleTreeResult, boolean>): Promise<boolean> => {
    if (pending.type === "ai") {
      const verdict = await context.ai!(pending.description, pending.scope);
      if (typeof verdict !== "boolean")
        throw new Error(`Rule tree node ${pending.id}: AI returned a non-boolean`);
      return verdict;
    }
    for (const child of pending.children) {
      const match = await resolveAI(child);
      if (pending.type === "and" && !match) return false;
      if (pending.type === "or" && match) return true;
    }
    return pending.type === "and";
  };
  return context.ai && typeof result !== "boolean" ? resolveAI(result) : result;
}

export const LARK_RULE_TREE_AI_INSTRUCTION =
  "Evaluate the following Boolean rule tree, not a flat list. An ai leaf matches its description. AND requires every child; OR requires at least one child. Static branches have already been resolved. Return whether this entire tree matches: ";

export function larkRuleTreePendingRules(result: LarkRuleTreeResult): string[] {
  return typeof result === "boolean"
    ? []
    : [LARK_RULE_TREE_AI_INSTRUCTION + JSON.stringify(result)];
}

interface LarkRuleTreeLeafResult {
  node: Extract<LarkRuleTree, { type: "leaf" }>;
  result: boolean | "ai";
}

function describeLarkRuleTreeLeaf(node: Extract<LarkRuleTree, { type: "leaf" }>): string {
  if (node.scope === "message") return describeLarkMessageRule(node.rule);
  if (node.scope === "user") return describeLarkUserRule(node.rule);
  return describeLarkConversationRule(node.rule);
}

function leafResultLabels(
  leaves: readonly LarkRuleTreeLeafResult[],
  predicate: (result: boolean | "ai") => boolean,
): string[] {
  return leaves
    .filter(({ result }) => predicate(result))
    .map(({ node }) => describeLarkRuleTreeLeaf(node));
}

export async function evaluateLarkRuleTreePolicy(
  allow: LarkRuleTree | null,
  deny: LarkRuleTree | null,
  context: TreeContext,
  emptyAllowDenies: boolean,
) {
  const denyLeaves: LarkRuleTreeLeafResult[] = [];
  const allowLeaves: LarkRuleTreeLeafResult[] = [];
  try {
    const denyResult = deny
      ? await evaluateLarkRuleTree(deny, {
          ...context,
          onLeafResult: (node, result) => denyLeaves.push({ node, result }),
        })
      : false;
    const allowResult = allow
      ? await evaluateLarkRuleTree(allow, {
          ...context,
          onLeafResult: (node, result) => allowLeaves.push({ node, result }),
        })
      : !emptyAllowDenies;
    return {
      proceed: denyResult !== true && allowResult !== false,
      staticAllow: allowResult === true,
      staticDeny: denyResult === true,
      allowRules: larkRuleTreePendingRules(allowResult),
      denyRules: larkRuleTreePendingRules(denyResult),
      error: null as string | null,
      denyMatchedRules: leafResultLabels(denyLeaves, (result) => result === true),
      allowUnmatchedRules: leafResultLabels(allowLeaves, (result) => result === false),
    };
  } catch (error) {
    return {
      proceed: false,
      staticAllow: false,
      staticDeny: false,
      allowRules: [],
      denyRules: [],
      error: error instanceof Error ? error.message : String(error),
      denyMatchedRules: [],
      allowUnmatchedRules: [],
    };
  }
}

/** Unknown sender/Python/AI branches remain possible during candidate selection. */
export function larkRuleTreeMayMatchChat(
  tree: LarkRuleTree | null,
  chat: { chatId: string; name: string | null; groupId?: string | null },
  privateChat = false,
): boolean {
  if (!tree) return false;
  if (tree.type !== "leaf") {
    const matches = tree.children.map((child) =>
      larkRuleTreeMayMatchChat(child, chat, privateChat),
    );
    return tree.type === "and" ? matches.every(Boolean) : matches.some(Boolean);
  }
  if (tree.scope !== "conversation") return true;
  const rule = tree.rule;
  if (rule.type === "private") return privateChat;
  if (rule.type === "all") return true;
  if (rule.type === "bot") return !privateChat;
  if (rule.type === "python") {
    const ids = getLarkRuleTreeChatIds(tree);
    return ids === null || ids.includes(chat.chatId);
  }
  if (privateChat) return false;
  if (rule.type === "group")
    return (
      rule.chatId === chat.chatId ||
      rule.groupId === chat.chatId ||
      !!(rule.groupId && (!chat.groupId || rule.groupId === chat.groupId))
    );
  if (rule.type !== "group_name_regex") return true;
  if (!chat.name) return true;
  try {
    return new RegExp(rule.pattern, "u").test(chat.name);
  } catch {
    return true;
  }
}

export function larkRuleTreeMayMatchConversation(
  tree: LarkRuleTree | null,
  privateChat: boolean,
): boolean {
  if (!tree) return false;
  if (tree.type !== "leaf") {
    const matches = tree.children.map((child) =>
      larkRuleTreeMayMatchConversation(child, privateChat),
    );
    return tree.type === "and" ? matches.every(Boolean) : matches.some(Boolean);
  }
  if (tree.scope !== "conversation") return true;
  if (tree.rule.type === "all" || tree.rule.type === "python") return true;
  return privateChat ? tree.rule.type === "private" : tree.rule.type !== "private";
}

export function larkRuleTreeLeaves(
  tree: LarkRuleTree | null | undefined,
): Extract<LarkRuleTree, { type: "leaf" }>[] {
  if (!tree) return [];
  return tree.type === "leaf" ? [tree] : tree.children.flatMap(larkRuleTreeLeaves);
}
