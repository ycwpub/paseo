import { describe, expect, it } from "vitest";
import { buildLarkReplyMessages } from "./lark-reply-message.js";

function elements(input: string) {
  return buildLarkReplyMessages(input).flatMap((message) => {
    expect(message.msgType).toBe("post");
    return JSON.parse(message.content).zh_cn.content.flat() as Array<{
      tag: string;
      text?: string;
      user_id?: string;
      href?: string;
      style?: string[];
    }>;
  });
}

describe("ordinary Lark reply messages", () => {
  it("keeps fenced and inline code mentions literal", () => {
    const mention = '<at user_id="ou-person">某人</at>';
    for (const input of [`\`\`\`xml\n${mention}\n\`\`\``, `示例：\`${mention}\``]) {
      const result = elements(input);
      expect(result.some((element) => element.tag === "at")).toBe(false);
      expect(result.map((element) => element.text ?? "").join("")).toContain(mention);
    }
  });

  it("keeps plain text, mentions and bare links as text", () => {
    const text = '你好 <at user_id="ou-person"></at> https://example.com';
    expect(buildLarkReplyMessages(text)).toEqual([
      { msgType: "text", content: JSON.stringify({ text }) },
    ]);
    expect(buildLarkReplyMessages(" \n ")).toEqual([]);
  });

  it("preserves Unicode and atomic mentions across long plain replies", () => {
    const text = "中".repeat(2999) + '😀<at user_id="ou-person">某人</at>' + "答".repeat(6000);
    const result = buildLarkReplyMessages(text);
    const chunks = result.map((message) => JSON.parse(message.content).text as string);
    expect(chunks.join("")).toBe(text);
    expect(chunks.every((chunk) => chunk.length <= 3000)).toBe(true);
    expect(chunks.every((chunk) => !/[\uD800-\uDBFF]$|^[\uDC00-\uDFFF]/u.test(chunk))).toBe(true);
    expect(
      chunks.filter((chunk) => chunk.includes('<at user_id="ou-person">某人</at>')),
    ).toHaveLength(1);
  });

  it("renders styles, headings, lists, links and mentions in an ordinary post", () => {
    const result = elements(
      '# 标题\n\n3. **粗体** 与 *斜体*、~~删除~~ [链接](https://example.com) <at user_id="ou-person"></at>',
    );
    expect(result).toContainEqual({ tag: "text", text: "标题", style: ["bold"] });
    expect(result).toContainEqual({ tag: "text", text: "3. " });
    expect(result).toContainEqual({ tag: "text", text: "粗体", style: ["bold"] });
    expect(result).toContainEqual({ tag: "text", text: "斜体", style: ["italic"] });
    expect(result).toContainEqual({ tag: "text", text: "删除", style: ["lineThrough"] });
    expect(result).toContainEqual({ tag: "a", text: "链接", href: "https://example.com" });
    expect(result).toContainEqual({ tag: "at", user_id: "ou-person" });
  });

  it("splits rich replies within the byte budget without losing content", () => {
    const text = "答😀".repeat(10000);
    const messages = buildLarkReplyMessages(`**${text}**`);
    expect(messages.length).toBeGreaterThan(1);
    expect(messages.every((message) => Buffer.byteLength(message.content) <= 16000)).toBe(true);
    expect(
      elements(`**${text}**`)
        .map((element) => element.text ?? "")
        .join(""),
    ).toBe(text);
    expect(elements(`**${text}**`).every((element) => element.style?.includes("bold"))).toBe(true);
  });

  it("does not turn user-supplied marker-like text into mentions", () => {
    const literal = "\uE0000\uE001";
    const result = elements(`**${literal}** <at user_id="ou-real"></at>`);
    expect(result.filter((element) => element.tag === "at")).toEqual([
      { tag: "at", user_id: "ou-real" },
    ]);
    expect(result.map((element) => element.text ?? "").join("")).toContain(literal);
  });

  it("keeps image references accessible without using a card", () => {
    expect(elements("![截图](https://example.com/image.png)")).toEqual([
      { tag: "a", text: "截图", href: "https://example.com/image.png" },
    ]);
  });

  it("keeps table cells together in ordinary post rows", () => {
    const messages = buildLarkReplyMessages(
      "| 项目 | 结果 |\n| --- | --- |\n| A | 通过 |\n| B | 失败 |",
    );
    expect(messages).toHaveLength(1);
    expect(messages[0]!.msgType).toBe("post");
    const rows = JSON.parse(messages[0]!.content).zh_cn.content as Array<Array<{ text: string }>>;
    const elementText = (element: { text: string }) => element.text;
    expect(rows.map((row) => row.map(elementText).join(""))).toEqual([
      "项目 | 结果",
      "A | 通过",
      "B | 失败",
    ]);
  });
});
