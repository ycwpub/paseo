import { describe, expect, test } from "vitest";
import * as trees from "./rule-tree.js";
import { LarkSubstituteModeCreateInputSchema } from "./substitute-types.js";
import { larkGroupProcessorRequiresRuleAgent } from "./group-processor-types.js";
import { LarkSubstituteModeSchema } from "./substitute-types.js";
import { validateWSOutboundMessage } from "../../validation/ws-outbound.js";

const leaf = {
  id: "m",
  type: "leaf",
  scope: "message",
  rule: { id: "r", type: "ai", description: "work" },
};
const input = {
  name: "test",
  enabled: true,
  botId: "bot",
  disclosure: { enabled: true, prompt: "" },
  target: { kind: "workspace", cwd: "/tmp", workspaceId: null },
};

describe("rule trees", () => {
  test("persists nullable overrides and rejects stage mismatches", () => {
    expect(
      LarkSubstituteModeCreateInputSchema.parse({
        ...input,
        messageAllowTree: leaf,
        audienceAllowTree: null,
      }),
    ).toHaveProperty("messageAllowTree", leaf);
    expect(
      LarkSubstituteModeCreateInputSchema.safeParse({ ...input, audienceAllowTree: leaf }).success,
    ).toBe(false);
  });
  test("guards structure before recursive parsing", () => {
    expect(trees.LarkRuleTreeSchema.safeParse({ ...leaf, children: [] }).success).toBe(false);
    expect(
      trees.LarkRuleTreeSchema.safeParse({
        id: "root",
        type: "and",
        children: [leaf],
        expression: "True",
      }).success,
    ).toBe(false);
    expect(
      trees.LarkRuleTreeSchema.safeParse({ id: "root", type: "and", children: [] }).success,
    ).toBe(false);
    expect(
      trees.LarkRuleTreeSchema.safeParse({ id: "root", type: "or", children: [leaf, leaf] })
        .success,
    ).toBe(false);
    let deep: unknown = leaf;
    for (let n = 0; n < 10000; n++) deep = { id: String(n), type: "and", children: [deep] };
    expect(trees.LarkRuleTreeSchema.safeParse(deep).success).toBe(false);
    expect(
      trees.LarkRuleTreeSchema.safeParse({
        id: "root",
        type: "or",
        children: Array.from({ length: 128 }, (_, n) => ({ ...leaf, id: String(n) })),
      }).success,
    ).toBe(false);
  });
  test("migrates groups as OR of ANDs and null suppresses legacy", () => {
    const config = {
      audienceAllowRuleGroups: [
        {
          id: "g",
          conversationRules: [{ id: "c", type: "all" as const }],
          userRules: [{ id: "u", type: "all" as const }],
        },
      ],
    };
    expect(trees.getLarkAudienceRuleTree(config, "allow")).toMatchObject({
      type: "or",
      children: [{ type: "and", children: [{ type: "or" }, { type: "or" }] }],
    });
    expect(
      trees.getLarkAudienceRuleTree({ ...config, audienceAllowTree: null }, "allow"),
    ).toBeNull();
    expect(
      trees.getLarkMessageRuleTree(
        { messageAllowlist: [], questionAllowlist: [{ id: "q", description: "ignored" }] },
        "allow",
      ),
    ).toBeNull();
  });
  test("detects nested AI and honors explicit override", () => {
    const tree = { id: "root", type: "and" as const, children: [leaf] } as trees.LarkRuleTree;
    expect(larkGroupProcessorRequiresRuleAgent({ messageAllowTree: tree })).toBe(true);
    expect(
      larkGroupProcessorRequiresRuleAgent({
        messageAllowTree: null,
        messageAllowlist: [{ type: "ai" }],
      }),
    ).toBe(false);
  });
  test("generated WS validator preserves valid trees and rejects malformed ones", () => {
    const mode = LarkSubstituteModeSchema.parse({
      ...input,
      id: "mode",
      createdAt: "",
      updatedAt: "",
      messageAllowTree: leaf,
      audienceAllowTree: null,
    });
    const wrap = (entry: unknown) => ({
      type: "session",
      message: {
        type: "channel.lark.substitute.list.response",
        payload: { requestId: "request", modes: [entry], error: null },
      },
    });
    const result = validateWSOutboundMessage(wrap(mode));
    expect(result.success).toBe(true);
    if (result.success)
      expect(result.data).toMatchObject({
        message: { payload: { modes: [{ messageAllowTree: leaf, audienceAllowTree: null }] } },
      });
    expect(
      validateWSOutboundMessage(
        wrap({ ...mode, messageAllowTree: { id: "root", type: "and", children: [] } }),
      ).success,
    ).toBe(false);
  });
  test("normalizes nested leaf rules through RPC and generated WS parsing", () => {
    const tree = {
      id: "root",
      type: "and",
      children: [
        {
          id: "leaf",
          type: "leaf",
          scope: "user",
          rule: { id: "rule", type: "user_open_id", openId: " ou_sender " },
        },
      ],
    };
    const mode = LarkSubstituteModeSchema.parse({
      ...input,
      id: "mode",
      createdAt: "",
      updatedAt: "",
      audienceAllowTree: tree,
    });
    expect(mode.audienceAllowTree).toMatchObject({
      children: [{ rule: { openId: "ou_sender", name: null, email: null } }],
    });
    const result = validateWSOutboundMessage({
      type: "session",
      message: {
        type: "channel.lark.substitute.list.response",
        payload: {
          requestId: "request",
          modes: [{ ...mode, audienceAllowTree: tree }],
          error: null,
        },
      },
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.skipped).toEqual([]);
    if (result.success)
      expect(result.data).toMatchObject({
        message: {
          payload: {
            modes: [
              {
                audienceAllowTree: {
                  children: [{ rule: { openId: "ou_sender", name: null, email: null } }],
                },
              },
            ],
          },
        },
      });
  });
});
