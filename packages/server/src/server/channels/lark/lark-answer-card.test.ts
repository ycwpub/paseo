import { describe, expect, it } from "vitest";
import {
  formatLarkAnswerCardText,
  larkAnswerCardBodies,
  splitLarkAnswerCardText,
} from "./lark-answer-card.js";

describe("answer card splitting", () => {
  it("reopens an oversized code block and repeats a continued table header", () => {
    const code = "```ts\n" + "const x = 42;\n".repeat(4000) + "```\n\n";
    const bodies = larkAnswerCardBodies(code);
    expect(bodies.length).toBeGreaterThan(1);
    expect(
      bodies.every((body) => body.startsWith("```ts\n") && body.trimEnd().endsWith("```")),
    ).toBe(true);
    const table = "| A | B |\n|---|---|\n" + "| 1 | 2 |\n".repeat(4000);
    expect(
      larkAnswerCardBodies(table).every((body) => body.startsWith("| A | B |\n|---|---|\n")),
    ).toBe(true);
  });
  it("uses card mention syntax while leaving code examples literal", () => {
    const mention = '<at user_id="ou-user">用户</at>';
    expect(
      formatLarkAnswerCardText(mention + "\n\n`" + mention + "`\n\n```xml\n" + mention + "\n```"),
    ).toBe('<at id="ou-user"></at>\n\n`' + mention + "`\n\n```xml\n" + mention + "\n```");
  });
  it("keeps a normal Markdown answer intact", () => {
    const text = "**结论**\n\n```ts\nconst x = 1;\n```\n\n| A | B |\n|---|---|\n| 1 | 2 |";
    expect(splitLarkAnswerCardText(text)).toEqual([text]);
  });
  it("preserves Unicode, mentions and all content in long answers", () => {
    const text = "详细说明😀\n\n".repeat(4000) + '<at user_id="ou-user"></at>';
    const chunks = splitLarkAnswerCardText(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.join("")).toBe(text);
    expect(chunks.every((chunk) => chunk.isWellFormed())).toBe(true);
    expect(chunks.every((chunk) => Buffer.byteLength(JSON.stringify(chunk)) <= 24000)).toBe(true);
    expect(chunks.filter((chunk) => chunk.includes('<at user_id="ou-user"></at>'))).toHaveLength(1);
  });
  it("keeps code blocks and tables together when they fit", () => {
    const code = "```ts\n" + "const x = 42;\n".repeat(200) + "```\n\n";
    const table = "| A | B |\n|---|---|\n" + "| 1 | 2 |\n".repeat(200);
    const chunks = splitLarkAnswerCardText("文字\n\n".repeat(3000) + code + table);
    expect(chunks.some((chunk) => chunk.includes(code))).toBe(true);
    expect(chunks.some((chunk) => chunk.includes(table))).toBe(true);
  });
});
