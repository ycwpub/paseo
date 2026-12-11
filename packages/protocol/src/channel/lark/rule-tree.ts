import { z } from "zod";
import {
  LarkSubstituteAudienceConversationRuleSchema,
  LarkSubstituteAudienceUserRuleSchema,
  type LarkSubstituteAudienceConversationRule,
  type LarkSubstituteAudienceUserRule,
  type LarkSubstituteAudienceRuleGroup,
} from "./substitute-audience-rule-groups.js";
import {
  LarkSubstituteMessageRuleSchema,
  type LarkSubstituteMessageRule,
} from "./message-rule-types.js";
import type {
  LarkSubstituteRule,
  LarkSubstituteAudienceRule,
  LarkSubstituteQuestionRule,
} from "./substitute-types.js";

export type LarkRuleTree =
  | { id: string; type: "and" | "or"; children: LarkRuleTree[] }
  | {
      id: string;
      type: "leaf";
      scope: "conversation";
      rule: LarkSubstituteAudienceConversationRule;
    }
  | { id: string; type: "leaf"; scope: "user"; rule: LarkSubstituteAudienceUserRule }
  | { id: string; type: "leaf"; scope: "message"; rule: LarkSubstituteMessageRule };

const RecursiveTreeSchema: z.ZodType<LarkRuleTree> = z.lazy(() =>
  z.union([
    z.strictObject({
      id: z.string().min(1),
      type: z.enum(["and", "or"]),
      children: z.array(RecursiveTreeSchema).min(1),
    }),
    z.discriminatedUnion("scope", [
      z.strictObject({
        id: z.string().min(1),
        type: z.literal("leaf"),
        scope: z.literal("conversation"),
        rule: LarkSubstituteAudienceConversationRuleSchema,
      }),
      z.strictObject({
        id: z.string().min(1),
        type: z.literal("leaf"),
        scope: z.literal("user"),
        rule: LarkSubstituteAudienceUserRuleSchema,
      }),
      z.strictObject({
        id: z.string().min(1),
        type: z.literal("leaf"),
        scope: z.literal("message"),
        rule: LarkSubstituteMessageRuleSchema,
      }),
    ]),
  ]),
);

// Bound work before invoking Zod's recursive parser, including cyclic JS inputs.
function isBoundedTree(value: unknown): boolean {
  const pending = [{ value, depth: 1 }];
  const ids = new Set<unknown>();
  let count = 0;
  while (pending.length) {
    const entry = pending.pop()!;
    if (++count > 128 || entry.depth > 8) {
      return false;
    }
    if (!entry.value || typeof entry.value !== "object" || Array.isArray(entry.value)) continue;
    const node = entry.value as Record<string, unknown>;
    if (ids.has(node.id)) {
      return false;
    }
    ids.add(node.id);
    if (Array.isArray(node.children)) {
      if (node.children.length + count + pending.length > 128) {
        return false;
      }
      for (const child of node.children) pending.push({ value: child, depth: entry.depth + 1 });
    }
  }
  return true;
}
export const LarkRuleTreeSchema: z.ZodType<LarkRuleTree> = z
  .custom<unknown>(isBoundedTree, {
    message: "Invalid rule tree: require typed nodes, unique ids, at most 128 nodes and depth 8",
  })
  .transform((value, ctx): LarkRuleTree => {
    // Keep recursion inside this boundary: AOT delegates this transform to Zod.
    const result = RecursiveTreeSchema.safeParse(value);
    if (!result.success) {
      for (const issue of result.error.issues) ctx.addIssue({ ...issue });
      return z.NEVER;
    }
    return result.data;
  });

function hasScope(tree: LarkRuleTree, scope: "message"): boolean {
  return tree.type === "leaf"
    ? tree.scope === scope
    : tree.children.some((child) => hasScope(child, scope));
}
export const LarkAudienceRuleTreeSchema = LarkRuleTreeSchema.refine(
  (tree) => !hasScope(tree, "message"),
  { message: "Audience trees require conversation/user leaves" },
);
export const LarkMessageRuleTreeSchema = LarkRuleTreeSchema.refine(
  (tree) => {
    const pending = [tree];
    while (pending.length) {
      const node = pending.pop()!;
      if (node.type === "leaf") {
        if (node.scope !== "message") return false;
      } else pending.push(...node.children);
    }
    return true;
  },
  { message: "Message trees require message leaves" },
);

export const LarkRuleTreeConfigShape = {
  audienceAllowTree: LarkAudienceRuleTreeSchema.nullable().optional(),
  audienceDenyTree: LarkAudienceRuleTreeSchema.nullable().optional(),
  messageAllowTree: LarkMessageRuleTreeSchema.nullable().optional(),
  messageDenyTree: LarkMessageRuleTreeSchema.nullable().optional(),
};

export interface LarkRuleTreeConfig {
  audienceAllowTree?: LarkRuleTree | null;
  audienceDenyTree?: LarkRuleTree | null;
  messageAllowTree?: LarkRuleTree | null;
  messageDenyTree?: LarkRuleTree | null;
  audienceAllowRuleGroups?: readonly LarkSubstituteAudienceRuleGroup[];
  audienceDenyRuleGroups?: readonly LarkSubstituteAudienceRuleGroup[];
  audienceAllowlist?: readonly LarkSubstituteAudienceRule[];
  audienceDenylist?: readonly LarkSubstituteAudienceRule[];
  messageAllowlist?: readonly LarkSubstituteMessageRule[];
  messageDenylist?: readonly LarkSubstituteMessageRule[];
  questionAllowlist?: readonly LarkSubstituteQuestionRule[];
  questionDenylist?: readonly LarkSubstituteQuestionRule[];
  allowlist?: readonly LarkSubstituteRule[];
  denylist?: readonly LarkSubstituteRule[];
}

function legacyGroup(
  rule: LarkSubstituteAudienceRule,
  kind: "allow" | "deny",
): LarkSubstituteAudienceRuleGroup {
  const conversationRules: LarkSubstituteAudienceConversationRule[] =
    rule.type === "user" || rule.type === "all"
      ? [
          { id: `${rule.id}-private`, type: "private" },
          ...(rule.type === "all" || kind === "deny"
            ? [{ id: `${rule.id}-groups`, type: "all_groups" as const }]
            : []),
        ]
      : [rule];
  let userRules: LarkSubstituteAudienceUserRule[];
  if (rule.type !== "user") userRules = [{ id: `${rule.id}-sender`, type: "all" }];
  else if (rule.openId) userRules = [{ ...rule, type: "user_open_id", openId: rule.openId }];
  else if (rule.email) userRules = [{ ...rule, type: "user_email", email: rule.email }];
  else userRules = [{ ...rule, type: "user_name", name: rule.name || "未知用户" }];
  return { id: rule.id, conversationRules, userRules };
}

function preserveLegacyPythonEligibility(
  leaf: Extract<LarkRuleTree, { type: "leaf" }>,
): LarkRuleTree {
  if (leaf.rule.type !== "python" || leaf.scope === "message") return leaf;
  const id = `${leaf.id}-eligibility`;
  const guard: LarkRuleTree =
    leaf.scope === "conversation"
      ? { id, type: "leaf", scope: "conversation", rule: { id, type: "all_groups" } }
      : { id, type: "leaf", scope: "user", rule: { id, type: "all_users" } };
  return { id: leaf.id, type: "and", children: [guard, { ...leaf, id: `${leaf.id}-predicate` }] };
}

export function getLarkAudienceRuleTree(
  config: LarkRuleTreeConfig,
  kind: "allow" | "deny",
): LarkRuleTree | null {
  const explicit = kind === "allow" ? config.audienceAllowTree : config.audienceDenyTree;
  if (explicit !== undefined) return explicit;
  const groups = kind === "allow" ? config.audienceAllowRuleGroups : config.audienceDenyRuleGroups;
  const list = kind === "allow" ? config.audienceAllowlist : config.audienceDenylist;
  const legacy = kind === "allow" ? config.allowlist : config.denylist;
  const resolved =
    groups ??
    (
      list ??
      legacy?.filter((rule): rule is LarkSubstituteAudienceRule => rule.type !== "question_type")
    )?.map((rule) => legacyGroup(rule, kind)) ??
    (kind === "allow"
      ? [
          {
            id: "legacy",
            conversationRules: [{ id: "all", type: "all_groups" as const }],
            userRules: [{ id: "all", type: "all_users" as const }],
          },
        ]
      : []);
  if (!resolved.length) return null;
  return {
    id: `${kind}-audience`,
    type: "or",
    children: resolved.map((group, index) => {
      const id = `${kind}-group-${index}`;
      return {
        id,
        type: "and",
        children: [
          {
            id: `${id}-conversation`,
            type: "or",
            children: group.conversationRules.map((rule, n) =>
              preserveLegacyPythonEligibility({
                id: `${id}-c-${n}`,
                type: "leaf",
                scope: "conversation",
                rule,
              }),
            ),
          },
          {
            id: `${id}-user`,
            type: "or",
            children: group.userRules.map((rule, n) =>
              preserveLegacyPythonEligibility({
                id: `${id}-u-${n}`,
                type: "leaf",
                scope: "user",
                rule,
              }),
            ),
          },
        ],
      };
    }),
  };
}

export function getLarkMessageRuleTree(
  config: LarkRuleTreeConfig,
  kind: "allow" | "deny",
): LarkRuleTree | null {
  const explicit = kind === "allow" ? config.messageAllowTree : config.messageDenyTree;
  if (explicit !== undefined) return explicit;
  const typed = kind === "allow" ? config.messageAllowlist : config.messageDenylist;
  const questions = kind === "allow" ? config.questionAllowlist : config.questionDenylist;
  const legacy = kind === "allow" ? config.allowlist : config.denylist;
  const rules =
    typed ??
    (
      questions ??
      legacy?.flatMap((rule) =>
        rule.type === "question_type" ? [{ id: rule.id, description: rule.description }] : [],
      ) ??
      []
    ).map((rule) => Object.assign({}, rule, { type: "ai" as const }));
  return rules.length
    ? {
        id: `${kind}-message`,
        type: "or",
        children: rules.map((rule, n) => ({
          id: `${kind}-m-${n}`,
          type: "leaf",
          scope: "message",
          rule,
        })),
      }
    : null;
}

export function larkRuleTreeHasAI(tree: LarkRuleTree | null | undefined): boolean {
  if (!tree) return false;
  return tree.type === "leaf"
    ? tree.rule.type === "ai" || tree.rule.type === "group_ai_category"
    : tree.children.some(larkRuleTreeHasAI);
}
