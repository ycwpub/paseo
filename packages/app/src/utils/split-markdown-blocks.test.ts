import { describe, expect, it } from "vitest";
import { splitMarkdownBlocks, splitMarkdownBlocksWithOffsets } from "./split-markdown-blocks";

describe("splitMarkdownBlocks", () => {
  it("segments paragraphs and trims empty boundary blocks", () => {
    expect(splitMarkdownBlocks("\nfirst\nline\n\n\nsecond\n\n")).toEqual(["first\nline", "second"]);
    expect(splitMarkdownBlocks("")).toEqual([]);
    expect(splitMarkdownBlocks(" \n\n")).toEqual([]);
  });

  it("keeps blank lines inside fenced code", () => {
    const fence = "```ts\nconst first = 1;\n\nconst second = 2;\n```";
    expect(splitMarkdownBlocks(`intro\n\n${fence}\n\noutro`)).toEqual(["intro", fence, "outro"]);
  });

  it("keeps lists and blockquotes structurally intact", () => {
    const list = "- first\n\n- second";
    const quote = "> first\n>\n> second";
    expect(splitMarkdownBlocks(`${list}\n\n${quote}`)).toEqual([list, quote]);
  });

  it("keeps a streaming unfinished fence intact", () => {
    const text = "```ts\nfirst\n\nsecond";
    expect(splitMarkdownBlocks(text)).toEqual([text]);
  });
});

describe("splitMarkdownBlocksWithOffsets", () => {
  it("distinguishes identical paragraphs by their source position", () => {
    expect(splitMarkdownBlocksWithOffsets("\nsame\n\nsame")).toEqual([
      { text: "same", startOffset: 1 },
      { text: "same", startOffset: 7 },
    ]);
  });

  it("keeps the final block identity while streaming appends text", () => {
    const before = splitMarkdownBlocksWithOffsets("intro\n\nfin");
    const after = splitMarkdownBlocksWithOffsets("intro\n\nfinish\n\nnext");
    expect(before.map((block) => block.startOffset)).toEqual([0, 7]);
    expect(after.map((block) => block.startOffset)).toEqual([0, 7, 15]);
    expect(after.map((block) => block.text)).toEqual(["intro", "finish", "next"]);
  });

  it("retains structural blank lines and exact source offsets", () => {
    const fence = "```ts\nfirst\n\nsecond\n```";
    const text = ` \n\n${fence}\n\n- first\n\n- second`;
    const blocks = splitMarkdownBlocksWithOffsets(text);
    expect(blocks.map((block) => block.text)).toEqual([fence, "- first\n\n- second"]);
    for (const block of blocks) {
      expect(text.slice(block.startOffset, block.startOffset + block.text.length)).toBe(block.text);
    }
    expect(splitMarkdownBlocksWithOffsets(" \n\n")).toEqual([]);
  });
});
