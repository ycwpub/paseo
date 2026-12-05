import { describe, expect, test } from "vitest";
import { LarkMessageRuleInputSchema, resolveLarkMessageRuleInput } from "./message-rule-input.js";

describe("resolveLarkMessageRuleInput", () => {
  const text = "归一化正文";
  const rawMessage = {
    message_id: "om_123",
    content: JSON.stringify({ text: "原始正文" }),
    body: { content: JSON.stringify({ text: "" }) },
    post: { zh_cn: { content: [[{ text: "富文本字段" }]] } },
  };

  test.each([undefined, { type: "message_text" as const }])("defaults to body text", (input) => {
    expect(resolveLarkMessageRuleInput({ input, text, rawMessage })).toBe(text);
  });

  test.each([
    ["message_id", "om_123"],
    ["content.text", "原始正文"],
    ["$.content.text", "原始正文"],
    ["body.content.text", ""],
    ["post.zh_cn.content[0][0].text", "富文本字段"],
  ])("extracts %s with JSON decoding and array indexing", (path, expected) => {
    expect(
      resolveLarkMessageRuleInput({ input: { type: "raw_message", path }, text, rawMessage }),
    ).toBe(expected);
  });

  test.each(["", "$", "content..text", "content[-1]", "content[*]", "content['text']", "content."])(
    "rejects invalid path %j",
    (path) => {
      expect(LarkMessageRuleInputSchema.safeParse({ type: "raw_message", path }).success).toBe(
        false,
      );
      expect(
        resolveLarkMessageRuleInput({ input: { type: "raw_message", path }, text, rawMessage }),
      ).toBeNull();
    },
  );

  test.each([
    undefined,
    {},
    { content: "broken json" },
    { content: '{"text":null}' },
    { content: '{"text":5}' },
    { content: '{"text":{}}' },
  ])("returns null for missing, invalid and non-string values", (invalidMessage) => {
    expect(
      resolveLarkMessageRuleInput({
        input: { type: "raw_message", path: "content.text" },
        text,
        rawMessage: invalidMessage,
      }),
    ).toBeNull();
  });

  test("does not traverse inherited properties", () => {
    expect(
      resolveLarkMessageRuleInput({
        input: { type: "raw_message", path: "toString" },
        text,
        rawMessage,
      }),
    ).toBeNull();
  });

  test("trims paths but preserves extracted string bytes", () => {
    const input = LarkMessageRuleInputSchema.parse({ type: "raw_message", path: " content.text " });
    expect(input).toEqual({ type: "raw_message", path: "content.text" });
    expect(
      resolveLarkMessageRuleInput({ input, text, rawMessage: { content: '{"text":" x\\n "}' } }),
    ).toBe(" x\n ");
  });
});
