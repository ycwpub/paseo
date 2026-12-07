import { describe, expect, test } from "vitest";
import { LarkSubstituteMessageRuleSchema } from "./substitute-types.js";
import * as substitute from "./substitute-types.js";
import * as messages from "../../messages.js";

const legacyInput = {
  name: "工作替身",
  enabled: true,
  botId: "bot",
  disclosure: { enabled: true, prompt: "【机器人代答】" },
  target: { kind: "workspace", cwd: "/repo", workspaceId: null },
};

describe("Lark bot dialogue rounds", () => {
  test("exports the shared default and bounded integer schema through messages", () => {
    expect(substitute.DEFAULT_LARK_BOT_DIALOGUE_ROUNDS).toBe(10);
    expect(messages.DEFAULT_LARK_BOT_DIALOGUE_ROUNDS).toBe(
      substitute.DEFAULT_LARK_BOT_DIALOGUE_ROUNDS,
    );
    expect(messages.LarkBotDialogueRoundsSchema).toBe(substitute.LarkBotDialogueRoundsSchema);
  });

  test.each([1, 10, 100])("accepts %s rounds", (rounds) => {
    expect(substitute.LarkBotDialogueRoundsSchema.parse(rounds)).toBe(rounds);
  });

  test.each([0, 101, 1.5, "10", null, undefined, NaN, Infinity])(
    "rejects invalid rounds %s",
    (rounds) => {
      expect(substitute.LarkBotDialogueRoundsSchema.safeParse(rounds).success).toBe(false);
    },
  );
});

describe.each([
  ["create", substitute.LarkSubstituteModeCreateInputSchema, legacyInput],
  ["update", substitute.LarkSubstituteModeUpdateInputSchema, legacyInput],
  [
    "persisted",
    substitute.LarkSubstituteModeSchema,
    { ...legacyInput, id: "mode", createdAt: "2026-12-04", updatedAt: "2026-12-04" },
  ],
])("substitute %s configuration", (_name, schema, input) => {
  test.each(["equals", "not_contains"])("retains %s input extraction in both lists", (type) => {
    const rule = {
      id: "field",
      type,
      value: "研发",
      input: { type: "raw_message", path: "message.content.text" },
    };
    const parsed = schema.parse({
      ...input,
      messageAllowlist: [rule],
      messageDenylist: [rule],
    });
    expect(parsed.messageAllowlist).toEqual([rule]);
    expect(parsed.messageDenylist).toEqual([rule]);
  });

  test("leaves legacy rounds optional with a runtime fallback of ten", () => {
    const parsed = schema.parse(input);
    expect(parsed.maxBotDialogueRounds).toBeUndefined();
    expect(parsed.maxBotDialogueRounds ?? substitute.DEFAULT_LARK_BOT_DIALOGUE_ROUNDS).toBe(10);
  });

  test.each([1, 10, 100])("retains %s configured rounds", (rounds) => {
    expect(schema.parse({ ...input, maxBotDialogueRounds: rounds }).maxBotDialogueRounds).toBe(
      rounds,
    );
  });

  test.each([0, 101, 1.5, "10", null])("rejects invalid configured rounds %s", (rounds) => {
    expect(schema.safeParse({ ...input, maxBotDialogueRounds: rounds }).success).toBe(false);
  });

  test("uses a work-only default that prohibits privacy disclosures and commitments", () => {
    const parsed = schema.parse(input);
    expect(parsed.customPrompt).toBe(substitute.DEFAULT_LARK_SUBSTITUTE_CUSTOM_PROMPT);
    expect(parsed.customPrompt).toContain("仅回答工作相关问题");
    expect(parsed.customPrompt).toContain("禁止泄露隐私信息");
    expect(parsed.customPrompt).toContain("禁止代替用户做承诺");
  });

  test.each(["", "自定义回答", "  保留格式\n"])("preserves custom prompt %j", (prompt) => {
    expect(schema.parse({ ...input, customPrompt: prompt }).customPrompt).toBe(prompt);
  });
});

describe("LarkSubstituteMessageRuleSchema", () => {
  test("parses not_contains rules and retains their extraction input", () => {
    const rule = {
      id: "not-contains",
      type: "not_contains",
      value: " blocked ",
      input: { type: "raw_message", path: " message_content.text " },
    };
    expect(LarkSubstituteMessageRuleSchema.parse(rule)).toEqual({
      ...rule,
      value: "blocked",
      input: { type: "raw_message", path: "message_content.text" },
    });
  });

  test.each(["", " \n "])("rejects empty not_contains content %j", (value) => {
    expect(
      LarkSubstituteMessageRuleSchema.safeParse({ id: "rule", type: "not_contains", value })
        .success,
    ).toBe(false);
  });
});
