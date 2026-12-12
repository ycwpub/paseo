import {
  getLarkAudienceRuleTree,
  getLarkMessageRuleTree,
  LarkRuleTreeSchema,
  type LarkRuleTree,
  type LarkRuleTreeConfig,
} from "./rule-tree.js";
import { larkTaskIdentityKey, type LarkTaskIdentity } from "./task-identity.js";

interface TriggerConfig extends LarkRuleTreeConfig {
  botId?: string | null;
  readIdentity?: LarkTaskIdentity;
  listenChats?: readonly string[];
  triggerPrefix?: string;
  identityBindings?: readonly (LarkRuleTreeConfig & {
    identity?: LarkTaskIdentity;
    listenChats?: readonly string[];
  })[];
}

function appendConstraint(tree: LarkRuleTree | null, leaf: LarkRuleTree): LarkRuleTree {
  const ids = new Set<string>();
  function visit(node: LarkRuleTree): void {
    ids.add(node.id);
    if (node.type !== "leaf") node.children.forEach(visit);
  }
  if (tree) visit(tree);
  function unique(base: string): string {
    let id = base;
    for (let n = 1; ids.has(id); n++) id = `${base}-${n}`;
    ids.add(id);
    return id;
  }
  leaf = { ...leaf, id: unique(leaf.id) };
  let result = leaf;
  if (tree)
    result =
      tree.type === "and"
        ? { ...tree, children: [...tree.children, leaf] }
        : { id: unique("legacy-trigger-and"), type: "and", children: [tree, leaf] };
  if (!LarkRuleTreeSchema.safeParse(result).success)
    throw new Error(
      "监听会话/触发前缀迁移超出规则树限制，请先精简名单树（最多 128 个节点、8 层）；原配置未保存",
    );
  return result;
}

function migrateConstraints<T extends TriggerConfig>(config: T, prefix: string): T {
  const chats = [...new Set(config.listenChats ?? [])];
  let result = { ...config };
  if (chats.length) {
    const tree = getLarkAudienceRuleTree(config, "allow");
    // An explicitly empty audience whitelist rejects everything; keep that meaning.
    result = {
      ...result,
      audienceAllowTree:
        tree === null
          ? null
          : appendConstraint(tree, {
              id: "legacy-listen-chats",
              type: "leaf",
              scope: "conversation",
              rule: {
                id: "legacy-listen-chats",
                type: "python",
                script: `result = value in ${JSON.stringify(chats)}`,
              },
            }),
      listenChats: [],
    };
  }
  if (prefix)
    result = {
      ...result,
      messageAllowTree: appendConstraint(getLarkMessageRuleTree(config, "allow"), {
        id: "legacy-trigger-prefix",
        type: "leaf",
        scope: "message",
        rule: {
          id: "legacy-trigger-prefix",
          type: "python",
          script: `result = message_text.strip().startswith(${JSON.stringify(prefix)})`,
        },
      }),
    };
  return result;
}

/** COMPAT: old task fields remain readable, but editable trees own the conditions. */
export function migrateLarkTriggerRules<T extends TriggerConfig>(config: T): T {
  const prefix = config.triggerPrefix ?? "";
  const read =
    config.readIdentity ?? (config.botId ? { type: "bot" as const, botId: config.botId } : null);
  const activeBinding = read
    ? config.identityBindings?.find(
        (entry) =>
          entry.identity && larkTaskIdentityKey(entry.identity) === larkTaskIdentityKey(read),
      )
    : undefined;
  const { identity: _identity, ...settings } = activeBinding ?? {};
  // Match runtime precedence before creating top-level trees. Otherwise a new prefix
  // tree could shadow an active account's more restrictive message whitelist.
  const result = migrateConstraints({ ...settings, ...config }, prefix);
  return {
    ...result,
    ...(config.triggerPrefix !== undefined ? { triggerPrefix: "" } : {}),
    ...(config.identityBindings
      ? {
          identityBindings: config.identityBindings.map((binding) =>
            migrateConstraints(binding, prefix),
          ),
        }
      : {}),
  };
}

/** A conservative finite scan range. null means that directory discovery is needed. */
export function getLarkRuleTreeChatIds(tree: LarkRuleTree | null): string[] | null {
  if (!tree) return [];
  if (tree.type === "leaf") {
    if (tree.scope !== "conversation") return null;
    if (tree.rule.type === "group") return tree.rule.groupId ? null : [tree.rule.chatId];
    if (tree.rule.type !== "python") return null;
    // Recognize only this literal predicate; never execute user scripts to plan scans.
    const match = /^result = value in (\[.*\])$/u.exec(tree.rule.script);
    if (!match) return null;
    try {
      const ids: unknown = JSON.parse(match[1]!);
      return Array.isArray(ids) && ids.every((id) => typeof id === "string")
        ? [...new Set(ids)]
        : null;
    } catch {
      return null;
    }
  }
  const ranges = tree.children.map(getLarkRuleTreeChatIds);
  if (tree.type === "or")
    return ranges.some((range) => range === null)
      ? null
      : [...new Set(ranges.flatMap((range) => range!))];
  const finite = ranges.filter((range): range is string[] => range !== null);
  return finite.length
    ? finite.reduce((ids, range) => ids.filter((id) => range.includes(id)))
    : null;
}
