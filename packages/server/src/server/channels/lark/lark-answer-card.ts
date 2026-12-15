import MarkdownIt from "markdown-it";
import { buildLarkReplyMessages } from "./lark-reply-message.js";
import type { LarkMessagePayload } from "./lark-transport-types.js";

const markdown = new MarkdownIt({ html: false });
// Leave room for feedback, the negative form and voice status on subsequent updates.
const MAX_BODY_BYTES = 24_000;

/** Split source at Markdown blocks first; never bisect a grapheme or an @ marker. */
export function splitLarkAnswerCardText(text: string): string[] {
  if (!text.trim()) return [];
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const offsets = [0];
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length);
  const boundaries = new Set([0, text.length]);
  for (const token of markdown.parse(text, {})) {
    if (token.level === 0 && token.map) {
      boundaries.add(offsets[token.map[0]] ?? text.length);
      boundaries.add(offsets[token.map[1]] ?? text.length);
    }
  }
  const positions = [...boundaries].sort((a, b) => a - b);
  const chunks: string[] = [];
  let current = "";
  let currentBytes = 2;
  const bytes = (value: string) => Buffer.byteLength(JSON.stringify(value));
  const append = (value: string) => {
    const valueBytes = bytes(value) - 2;
    if (currentBytes + valueBytes > MAX_BODY_BYTES && current) {
      chunks.push(current);
      current = "";
      currentBytes = 2;
    }
    current += value;
    currentBytes += valueBytes;
  };
  const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const appendLine = (line: string) => {
    if (bytes(line) <= MAX_BODY_BYTES) {
      append(line);
      return;
    }
    for (const atom of line.split(
      /(<at\s+user_id="[^"]+"\s*>[^<]*<\/at>|`[^`\n]+`|\[[^\]\n]*\]\([^)\n]*\))/giu,
    )) {
      if (bytes(atom) <= MAX_BODY_BYTES) {
        append(atom);
        continue;
      }
      if (/^<at\s/iu.test(atom)) throw new Error("飞书回答中的 @ 标记过长");
      for (const { segment } of graphemes.segment(atom)) {
        if (bytes(segment) > MAX_BODY_BYTES) throw new Error("飞书回答中的单个字符过长");
        append(segment);
      }
    }
  };
  for (let index = 1; index < positions.length; index++) {
    const block = text.slice(positions[index - 1], positions[index]);
    if (bytes(block) <= MAX_BODY_BYTES) {
      append(block);
      continue;
    }
    // Oversized blocks split at lines, then protected inline atoms / graphemes.
    for (const line of block.match(/[^\n]*\n|[^\n]+$/gu) ?? []) appendLine(line);
  }
  if (current) chunks.push(current);
  return chunks;
}

function mappedBlocks(text: string) {
  const lines = text.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
  const offsets = [0];
  for (const line of lines) offsets.push(offsets.at(-1)! + line.length);
  return markdown.parse(text, {}).flatMap((token) =>
    token.map && token.level === 0
      ? [
          {
            token,
            start: offsets[token.map[0]] ?? text.length,
            end: offsets[token.map[1]] ?? text.length,
          },
        ]
      : [],
  );
}

/** Restore Markdown context when a platform-sized card starts inside a large block. */
export function larkAnswerCardBodies(text: string): string[] {
  const blocks = mappedBlocks(text);
  let offset = 0;
  return splitLarkAnswerCardText(text).map((source) => {
    const end = offset + source.length;
    let prefix = "";
    let suffix = "";
    for (const block of blocks) {
      if (block.token.type === "fence") {
        const fence = block.token.markup;
        if (offset > block.start && offset < block.end) prefix = `${fence}${block.token.info}\n`;
        if (end > block.start && end < block.end)
          suffix = `${source.endsWith("\n") ? "" : "\n"}${fence}\n`;
      }
      if (block.token.type === "table_open" && offset > block.start && offset < block.end) {
        const header = text.slice(block.start, block.end).split("\n").slice(0, 2).join("\n");
        prefix = `${header}\n`;
      }
    }
    offset = end;
    const body = prefix + source + suffix;
    // Excessively long fence metadata or table headers cannot fit a platform card.
    if (Buffer.byteLength(JSON.stringify(body)) > 28_000)
      throw new Error("飞书回答的代码标记或表格表头过长");
    return body;
  });
}

/** Card Markdown uses id rather than the user_id attribute of ordinary IM text. */
export function formatLarkAnswerCardText(text: string): string {
  const code = mappedBlocks(text).filter(({ token }) =>
    ["fence", "code_block"].includes(token.type),
  );
  let offset = 0;
  const rewrite = (source: string) =>
    source.replace(
      /(`+)[^\n]*?\1|<at\s+user_id="([^"]+)"\s*>[^<]*<\/at>/giu,
      (match, ticks: string | undefined, id: string | undefined) =>
        ticks ? match : `<at id="${id}"></at>`,
    );
  let result = "";
  for (const block of code) {
    result += rewrite(text.slice(offset, block.start)) + text.slice(block.start, block.end);
    offset = block.end;
  }
  return result + rewrite(text.slice(offset));
}

export function larkAnswerBodyCard(text: string): Record<string, unknown> {
  return {
    schema: "2.0",
    body: { elements: [{ tag: "markdown", content: formatLarkAnswerCardText(text) }] },
  };
}

export interface LarkFinalAnswerChunk {
  payload: LarkMessagePayload;
  cardText?: string;
}

export function buildLarkFinalAnswerChunks(
  text: string,
  cardEnabled: boolean,
): LarkFinalAnswerChunk[] {
  if (!cardEnabled) return buildLarkReplyMessages(text).map((payload) => ({ payload }));
  return larkAnswerCardBodies(text).map((cardText) => ({
    payload: { msgType: "interactive", content: JSON.stringify(larkAnswerBodyCard(cardText)) },
    cardText,
  }));
}
