import MarkdownIt from "markdown-it";

const markdownBlockParser = new MarkdownIt();

export function splitMarkdownBlocks(text: string): string[] {
  return splitMarkdownBlocksWithOffsets(text).map((block) => block.text);
}

export function splitMarkdownBlocksWithOffsets(
  text: string,
): { text: string; startOffset: number }[] {
  if (text.length === 0) {
    return [];
  }

  const blocks: { text: string; startOffset: number }[] = [];
  let currentLines: string[] = [];
  let startOffset = 0;
  let offset = 0;
  let sawBlockSeparator = false;
  const lines = text.split("\n");
  const structuralBlankLines = getStructuralBlankLines(text, lines);

  for (const [index, line] of lines.entries()) {
    const lineStartOffset = offset;
    offset += line.length + 1;
    const isBlankLine = line.trim().length === 0;

    if (isBlankLine && structuralBlankLines.has(index)) {
      if (currentLines.length === 0) {
        startOffset = lineStartOffset;
      }
      currentLines.push(line);
      continue;
    }

    if (isBlankLine) {
      if (currentLines.length > 0) {
        sawBlockSeparator = true;
      }
      continue;
    }

    if (sawBlockSeparator) {
      blocks.push({ text: currentLines.join("\n"), startOffset });
      currentLines = [];
      sawBlockSeparator = false;
    }

    if (currentLines.length === 0) {
      startOffset = lineStartOffset;
    }
    currentLines.push(line);
  }

  if (currentLines.length > 0) {
    blocks.push({ text: currentLines.join("\n"), startOffset });
  }

  return blocks.filter((block) => block.text.length > 0);
}

function getStructuralBlankLines(text: string, lines: string[]): Set<number> {
  const blankLines = new Set<number>();
  for (const token of markdownBlockParser.parse(text, {})) {
    if (token.level !== 0 || !token.map) {
      continue;
    }
    const [start, end] = token.map;
    for (let index = start; index < end - 1; index += 1) {
      if (lines[index]?.trim().length === 0) {
        blankLines.add(index);
      }
    }
  }
  return blankLines;
}
