import { describe, expect, test } from "vitest";
import { formatLarkTaskMessageBody } from "./lark-task-message-body";

describe("formatLarkTaskMessageBody", () => {
  test("displays preconverted personal JSON including structured fields", () => {
    const body = {
      text: "1+1",
      richText: {
        elementIds: ["p"],
        elements: {
          dictionary: {
            p: { tag: 1, property: { content: "1+1" } },
          },
        },
      },
    };
    const raw = { type: 14, content: JSON.stringify(body) };
    expect(formatLarkTaskMessageBody("1+1", raw)).toBe(JSON.stringify(body, null, 2));
  });

  test.each([4, 2, 14, 5])(
    "shows decoded personal message content for protocol type %s instead of encoded bytes",
    (type) => {
      const rawMessage = { id: "personal-message", type, content: "CgTkuK3mlofjgII=" };
      const before = JSON.stringify(rawMessage);
      const text = "  中文😀\n正常消息正文  ";
      expect(formatLarkTaskMessageBody(text, rawMessage)).toBe(text);
      expect(JSON.stringify(rawMessage)).toBe(before);
    },
  );

  test("does not expose encoded bytes when decoded personal content is empty", () => {
    expect(formatLarkTaskMessageBody("", { type: 4, content: "CgA=" })).toBe("");
  });

  test("retains bot JSON formatting when its type is a string", () => {
    expect(formatLarkTaskMessageBody("中文", { type: "text", content: '{"text":"中文"}' })).toBe(
      '{\n  "text": "中文"\n}',
    );
  });

  test("displays original card structure and button values instead of normalized labels", () => {
    const card = {
      elements: [
        { tag: "markdown", content: "报警正文" },
        {
          tag: "button",
          text: { tag: "plain_text", content: "确认报警" },
          value: { result_id: 123, action: "confirm", enabled: false },
        },
      ],
    };
    const rawMessage = { message_id: "om_card", content: JSON.stringify(card) };
    const before = JSON.stringify(rawMessage);
    const display = formatLarkTaskMessageBody("报警正文\n[确认报警]", rawMessage);
    expect(display).toBe(JSON.stringify(card, null, 2));
    expect(JSON.parse(display)).toEqual(card);
    expect(JSON.stringify(rawMessage)).toBe(before);
  });

  test("preserves text-message JSON, Unicode, escapes, and embedded newlines", () => {
    const body = { text: '  中文😀 "引号"\n下一行\t两个空格  ' };
    expect(formatLarkTaskMessageBody("归一化正文", { content: JSON.stringify(body) })).toBe(
      JSON.stringify(body, null, 2),
    );
  });

  test.each(
    [[], [{ tag: "markdown", content: "富文本" }], null, false, 0, "正文"].map((value) => ({
      value,
    })),
  )("formats valid JSON values including empty or falsy values: %j", ({ value }) => {
    const display = formatLarkTaskMessageBody("不应回退", {
      content: JSON.stringify(value),
    });
    expect(display).toBe(JSON.stringify(value, null, 2));
    expect(JSON.parse(display)).toEqual(value);
  });

  test.each(["不是 JSON\n  保留空白", '{"text":', "", "  \n\t  "])(
    "preserves the exact original content when JSON parsing fails: %j",
    (content) => {
      expect(formatLarkTaskMessageBody("归一化正文", { content })).toBe(content);
    },
  );

  test.each([undefined, null, {}, { content: null }, { content: { text: "unexpected" } }])(
    "retains the legacy body when no original content string was saved: %j",
    (rawMessage) => {
      expect(formatLarkTaskMessageBody("  历史正文\n", rawMessage)).toBe("  历史正文\n");
    },
  );

  test("deserializes only the outer content string", () => {
    const nestedJsonString = '{"text":"嵌套字符串保持原值"}';
    const display = formatLarkTaskMessageBody("归一化正文", {
      content: JSON.stringify(nestedJsonString),
    });
    expect(JSON.parse(display)).toBe(nestedJsonString);
  });
});
