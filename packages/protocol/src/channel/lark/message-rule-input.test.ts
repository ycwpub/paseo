import { describe, expect, test } from "vitest";
import { LarkMessageRuleInputSchema, resolveLarkMessageRuleInput } from "./message-rule-input.js";

describe("resolveLarkMessageRuleInput", () => {
  const text = "归一化正文";
  const rawMessage = {
    message_id: "om_123",
    content: JSON.stringify({ text: "原始正文", title: "任意字段" }),
    body: { content: JSON.stringify({ text: "" }) },
    post: { zh_cn: { content: [[{ text: "富文本字段" }]] } },
  };

  test.each([undefined, { type: "message_text" as const }])("defaults to body text", (input) => {
    expect(resolveLarkMessageRuleInput({ input, text, rawMessage })).toBe(text);
  });

  test.each([undefined, {}, rawMessage])(
    "resolves message_text without requiring raw fields",
    (sourceMessage) => {
      const input = { type: "raw_message" as const, path: " message_text " };
      expect(LarkMessageRuleInputSchema.safeParse(input).success).toBe(true);
      expect(
        resolveLarkMessageRuleInput({ input, text: " 正文\n ", rawMessage: sourceMessage }),
      ).toBe(" 正文\n ");
      expect(resolveLarkMessageRuleInput({ input, text: "", rawMessage: sourceMessage })).toBe("");
    },
  );

  test.each([
    ["message.message_id", "om_123"],
    ["message.content.text", "原始正文"],
    ["message.content", rawMessage.content],
    ["message_content", rawMessage.content],
    ["message_content.text", "原始正文"],
    ["message_content.title", "任意字段"],
    ["message.body.content.text", ""],
    ["message.post.zh_cn.content[0][0].text", "富文本字段"],
  ])("extracts %s with JSON decoding and array indexing", (path, expected) => {
    expect(
      resolveLarkMessageRuleInput({ input: { type: "raw_message", path }, text, rawMessage }),
    ).toBe(expected);
  });

  test.each([
    "",
    "$",
    "message",
    "message_content.",
    "message.",
    "content",
    "content.text",
    "content.xxx",
    "body.content.text",
    "body.xxx",
    "message_id",
    "$.message.content.text",
    "$.content.text",
    "messge.content.text",
    "message.content..text",
    "message.content[-1]",
    "message.content[*]",
    "message.content['text']",
    "message.content.",
  ])("rejects invalid path %j", (path) => {
    expect(LarkMessageRuleInputSchema.safeParse({ type: "raw_message", path }).success).toBe(false);
    expect(
      resolveLarkMessageRuleInput({ input: { type: "raw_message", path }, text, rawMessage }),
    ).toBeNull();
  });

  test.each([
    { content: ' {"text":" x\\n "} ' },
    { body: { content: ' {"text":" x\\n "} ' } },
    { content: ' {"text":" x\\n "} ', body: { content: '{"text":"body"}' } },
  ])("reads message_content as the complete raw content string", (sourceMessage) => {
    const input = { type: "raw_message" as const, path: " message_content " };
    expect(LarkMessageRuleInputSchema.parse(input)).toEqual({
      type: "raw_message",
      path: "message_content",
    });
    expect(resolveLarkMessageRuleInput({ input, text, rawMessage: sourceMessage })).toBe(
      ' {"text":" x\\n "} ',
    );
  });

  test.each([undefined, {}, { content: null }, { content: { text: "object" } }])(
    "does not stringify missing or non-string message_content",
    (sourceMessage) => {
      expect(
        resolveLarkMessageRuleInput({
          input: { type: "raw_message", path: "message_content" },
          text,
          rawMessage: sourceMessage,
        }),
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
        input: { type: "raw_message", path: "message.content.text" },
        text,
        rawMessage: invalidMessage,
      }),
    ).toBeNull();
  });

  test("does not traverse inherited properties", () => {
    expect(
      resolveLarkMessageRuleInput({
        input: { type: "raw_message", path: "message.toString" },
        text,
        rawMessage,
      }),
    ).toBeNull();
  });

  test("trims paths but preserves extracted string bytes", () => {
    const input = LarkMessageRuleInputSchema.parse({
      type: "raw_message",
      path: " message.content.text ",
    });
    expect(input).toEqual({ type: "raw_message", path: "message.content.text" });
    expect(
      resolveLarkMessageRuleInput({ input, text, rawMessage: { content: '{"text":" x\\n "}' } }),
    ).toBe(" x\n ");
  });

  test("reads the supplied message rather than a nested message property", () => {
    expect(
      resolveLarkMessageRuleInput({
        input: { type: "raw_message", path: "message.content.text" },
        text,
        rawMessage: {
          content: '{"text":"outer"}',
          message: { content: '{"text":"inner"}' },
        },
      }),
    ).toBe("outer");
  });

  test("keeps path length bounded", () => {
    for (const path of ["message." + "x".repeat(492), "message." + "x".repeat(493)]) {
      expect(LarkMessageRuleInputSchema.safeParse({ type: "raw_message", path }).success).toBe(
        path.length === 500,
      );
      expect(
        resolveLarkMessageRuleInput({
          input: { type: "raw_message", path },
          text,
          rawMessage: { [path.slice("message.".length)]: "value" },
        }),
      ).toBe(path.length === 500 ? "value" : null);
    }
  });

  test.each([
    { content: '{"text":"content"}' },
    { body: { content: '{"text":"content"}' } },
    { content: { text: "content" } },
    { content: '{"text":"content"}', body: { content: '{"text":"body"}' } },
  ])("resolves message_content.text from event and API content", (sourceMessage) => {
    expect(
      resolveLarkMessageRuleInput({
        input: { type: "raw_message", path: "message_content.text" },
        text,
        rawMessage: sourceMessage,
      }),
    ).toBe("content");
    expect(
      LarkMessageRuleInputSchema.safeParse({
        type: "raw_message",
        path: "message_content.text",
      }).success,
    ).toBe(true);
  });

  test.each([null, undefined, "", "invalid", '{"text":null}', '{"text":5}'])(
    "does not fall back from invalid top-level message_content %j",
    (content) => {
      expect(
        resolveLarkMessageRuleInput({
          input: { type: "raw_message", path: "message_content.text" },
          text,
          rawMessage: { content, body: { content: '{"text":"body"}' } },
        }),
      ).toBeNull();
    },
  );

  test("supports message_content array paths without modifying the message", () => {
    const sourceMessage = { body: { content: '{"zh_cn":{"content":[[{"text":"array"}]]}}' } };
    const before = JSON.stringify(sourceMessage);
    expect(
      resolveLarkMessageRuleInput({
        input: { type: "raw_message", path: "message_content.zh_cn.content[0][0].text" },
        text,
        rawMessage: sourceMessage,
      }),
    ).toBe("array");
    expect(JSON.stringify(sourceMessage)).toBe(before);
  });
});
