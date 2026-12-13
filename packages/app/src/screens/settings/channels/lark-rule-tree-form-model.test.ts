import { describe, expect, test } from "vitest";
import type { LarkRuleTree } from "@getpaseo/protocol/messages";
import {
  createLarkRuleTreeNode,
  resolveLarkRuleFormTrees,
  validateLarkRuleFormTrees,
  larkRuleFormRequiresAgent,
} from "./lark-rule-tree-form-model";
import { assertLarkMessageRuleInputSupported } from "./lark-substitute-rule-form-model";
import { getLarkSubstituteRuleListOptions } from "./lark-substitute-rule-list-options";
import {
  buildProcessorInput,
  formFromProcessor,
  validateProcessorForm,
} from "./lark-group-message-processor-form-model";

const leaf: LarkRuleTree = {
  id: "message",
  type: "leaf",
  scope: "message",
  rule: { id: "predicate", type: "contains", value: "  alert  " },
};

describe("rule tree form model", () => {
  test("defaults conversation and user leaves to their first dropdown options", () => {
    const options = getLarkSubstituteRuleListOptions();
    expect(createLarkRuleTreeNode("leaf", "conversation")).toMatchObject({
      type: "leaf",
      scope: "conversation",
      rule: { type: options.conversation[0]!.value, chatId: "" },
    });
    expect(createLarkRuleTreeNode("leaf", "user")).toMatchObject({
      type: "leaf",
      scope: "user",
      rule: { type: options.user[0]!.value },
    });
  });

  test("defaults message leaves to the first dropdown option without an expression", () => {
    const options = getLarkSubstituteRuleListOptions();
    expect(options.message[0]!.value).toBe("regex");
    expect(createLarkRuleTreeNode("leaf", "message")).toMatchObject({
      type: "leaf",
      scope: "message",
      rule: { type: options.message[0]!.value, pattern: "" },
    });
  });

  test("creates empty composites", () => {
    expect(createLarkRuleTreeNode("and", "message")).toMatchObject({ type: "and", children: [] });
  });

  test("migrates groups as OR of conversation OR AND user OR", () => {
    const trees = resolveLarkRuleFormTrees({
      audienceAllowRuleGroups: [
        {
          id: "group",
          conversationRules: [
            { id: "c1", type: "private" },
            { id: "c2", type: "all_groups" },
          ],
          userRules: [{ id: "u1", type: "all_users" }],
        },
        {
          id: "group2",
          conversationRules: [{ id: "c3", type: "all_groups" }],
          userRules: [{ id: "u2", type: "all_bots" }],
        },
      ],
      messageAllowlist: [leaf.rule as never],
    });
    expect(trees.audienceAllowTree).toMatchObject({
      type: "or",
      children: [
        {
          type: "and",
          children: [
            { type: "or", children: [{ scope: "conversation" }, { scope: "conversation" }] },
            { type: "or", children: [{ scope: "user" }] },
          ],
        },
        { type: "and" },
      ],
    });
    expect(trees.messageAllowTree).toMatchObject({ type: "or", children: [{ scope: "message" }] });
    expect(validateLarkRuleFormTrees(trees)).toBeDefined();
  });

  test("explicit null overrides populated legacy lists", () => {
    const trees = resolveLarkRuleFormTrees({
      messageAllowTree: null,
      messageAllowlist: [leaf.rule as never],
    });
    expect(trees.messageAllowTree).toBeNull();
    expect(resolveLarkRuleFormTrees({ messageAllowlist: [] }).messageAllowTree).toBeNull();
  });

  test("validates nested leaves and trims their predicates", () => {
    const trees = validateLarkRuleFormTrees({
      messageAllowTree: { id: "and", type: "and", children: [leaf] },
    });
    expect(trees.messageAllowTree).toMatchObject({
      children: [{ rule: { value: "alert" } }],
    });
  });

  test.each([
    [{ id: "empty", type: "or", children: [] }, /至少/u],
    [{ ...leaf, id: "" }, /标识/u],
    [{ id: "dupe", type: "and", children: [leaf, leaf] }, /重复/u],
    [{ ...leaf, rule: { id: "p", type: "contains", value: " " } }, /匹配内容/u],
    [{ ...leaf, scope: "user" }, /范围/u],
  ])("rejects invalid trees", (tree, error) => {
    expect(() => validateLarkRuleFormTrees({ messageAllowTree: tree as LarkRuleTree })).toThrow(
      error,
    );
  });

  test("rejects too deep trees and audience/message scope mixing", () => {
    let tree: LarkRuleTree = leaf;
    for (let i = 0; i < 40; i++) tree = { id: `depth-${i}`, type: "and", children: [tree] };
    expect(() => validateLarkRuleFormTrees({ messageAllowTree: tree })).toThrow(/层/u);
    expect(() => validateLarkRuleFormTrees({ audienceAllowTree: leaf })).toThrow(/范围/u);
  });

  test("nested AI detection respects null and legacy fallback", () => {
    const ai: LarkRuleTree = { ...leaf, rule: { id: "ai", type: "ai", description: "研发" } };
    expect(
      larkRuleFormRequiresAgent({ messageAllowTree: { id: "or", type: "or", children: [ai] } }),
    ).toBe(true);
    expect(larkRuleFormRequiresAgent({ messageAllowlist: [ai.rule as never] })).toBe(true);
    expect(
      larkRuleFormRequiresAgent({ messageAllowTree: null, messageAllowlist: [ai.rule as never] }),
    ).toBe(false);
    expect(
      larkRuleFormRequiresAgent({
        audienceDenyTree: {
          id: "and",
          type: "and",
          children: [
            {
              id: "group-ai",
              type: "leaf",
              scope: "conversation",
              rule: { id: "p", type: "group_ai_category", description: "研发群" },
            },
          ],
        },
      }),
    ).toBe(true);
  });

  test("raw-message capability gating inspects nested active trees", () => {
    const tree: LarkRuleTree = {
      ...leaf,
      rule: {
        id: "raw",
        type: "regex",
        pattern: "alert",
        input: { type: "raw_message", path: "message.content" },
      },
    };
    expect(() =>
      assertLarkMessageRuleInputSupported(
        {
          messageAllowTree: { id: "and", type: "and", children: [tree] },
        },
        false,
      ),
    ).toThrow(/更新/u);
    expect(() =>
      assertLarkMessageRuleInputSupported(
        {
          messageAllowTree: null,
          messageAllowlist: [tree.rule as never],
        },
        false,
      ),
    ).not.toThrow();
  });

  test("processor saves and reloads all four trees without flattening", () => {
    const form = {
      ...formFromProcessor(null, []),
      name: "规则树",
      botId: "bot",
      provider: "codex",
      cwd: "/repo",
      messageAllowTree: { id: "and", type: "and", children: [leaf] } as LarkRuleTree,
      audienceAllowTree: null,
    };
    const saved = buildProcessorInput({
      form,
      ...validateProcessorForm(form, "existing"),
      cwd: form.cwd,
      projectId: null,
    });
    expect(saved).toMatchObject({
      audienceAllowTree: null,
      audienceDenyTree: null,
      messageDenyTree: null,
      messageAllowTree: { type: "and", children: [{ rule: { value: "alert" } }] },
    });
    const reloaded = formFromProcessor(
      { ...saved, id: "processor", target: saved.target } as never,
      [],
    );
    expect(reloaded.messageAllowTree).toEqual(saved.messageAllowTree);
  });

  test("Bash nested AI requires a provider and supported rule agent", () => {
    const form = {
      ...formFromProcessor(null, []),
      name: "规则树",
      botId: "bot",
      cwd: "/repo",
      processingType: "bash" as const,
      bashScript: "true",
      provider: "",
      messageAllowTree: {
        id: "or",
        type: "or",
        children: [
          {
            ...leaf,
            rule: { id: "ai", type: "ai", description: "研发" },
          },
        ],
      } as LarkRuleTree,
    };
    expect(() => validateProcessorForm(form, "existing", true, false)).toThrow(/AI/u);
    expect(() => validateProcessorForm(form, "existing")).toThrow(/模型提供方/u);
  });
});
