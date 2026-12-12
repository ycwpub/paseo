import { imageMarkdown } from "./markdown.js";
import { syntaxRuns } from "./syntax.js";
import type { ImageBlock } from "../../shared/creative.js";
type Token = ReturnType<typeof imageMarkdown.parse>[number];

export function escapeSvg(value: string): string {
  return [...value]
    .filter((char) => {
      const point = char.codePointAt(0)!;
      return point >= 32 || point === 9 || point === 10 || point === 13;
    })
    .join("")
    .replace(
      /[&<>"']/g,
      (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[char]!,
    );
}
interface Ink {
  fg: string;
  muted: string;
  code: string;
  border: string;
  accent: string;
}
interface Run {
  text: string;
  color?: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  strike?: boolean;
}

function inlineRuns(tokens: Token[]): Run[] {
  const result: Run[] = [];
  const style: Omit<Run, "text"> = {};
  for (const token of tokens) {
    if (token.type === "strong_open") style.bold = true;
    else if (token.type === "strong_close") style.bold = false;
    else if (token.type === "em_open") style.italic = true;
    else if (token.type === "em_close") style.italic = false;
    else if (token.type === "s_open") style.strike = true;
    else if (token.type === "s_close") style.strike = false;
    else if (token.type === "code_inline")
      result.push({ ...style, code: true, text: token.content });
    else if (token.type === "softbreak" || token.type === "hardbreak") result.push({ text: "\n" });
    else if (token.type === "image") result.push({ ...style, text: token.content });
    else if (token.type === "text") result.push({ ...style, text: token.content });
  }
  return result;
}

function textLines(
  runs: Run[],
  x: number,
  y: number,
  width: number,
  size: number,
  ink: Ink,
  bold = false,
) {
  const fragments: string[] = [];
  let cursor = x;
  let baseline = y;
  for (const run of runs) {
    let buffer = "";
    let start = cursor;
    const flush = () => {
      if (!buffer) return;
      fragments.push(
        `<text x="${start}" y="${baseline}" fill="${run.color ?? (run.code ? ink.accent : ink.fg)}"${run.color ? ' data-syntax-color="true"' : ""} font-size="${size}" font-weight="${bold || run.bold ? "bold" : "normal"}" font-style="${run.italic ? "italic" : "normal"}" font-family="${run.code ? "monospace" : "sans-serif"}" text-decoration="${run.strike ? "line-through" : "none"}" xml:space="preserve">${escapeSvg(buffer)}</text>`,
      );
      buffer = "";
    };
    for (const char of run.text) {
      const advance = (char.codePointAt(0)! > 255 ? 1 : 0.62) * size;
      if (char === "\n" || cursor + advance > x + width) {
        flush();
        baseline += size * 1.5;
        cursor = x;
        start = cursor;
        if (char === "\n") continue;
      }
      if (!buffer) start = cursor;
      buffer += char;
      cursor += advance;
    }
    flush();
  }
  return { svg: fragments.join(""), height: baseline - y + size * 1.5 };
}

function tableRows(tokens: Token[]) {
  const rows: { header: boolean; cells: Run[][] }[] = [];
  let header = false;
  for (const token of tokens) {
    if (token.type === "thead_open") header = true;
    if (token.type === "thead_close") header = false;
    if (token.type === "tr_open") rows.push({ header, cells: [] });
    if (token.type === "inline") rows.at(-1)?.cells.push(inlineRuns(token.children ?? []));
  }
  return rows;
}
function isDiagram(token: Token, masked: boolean) {
  return !masked && token.type === "fence" && token.info.trim().split(/\s/)[0] === "mermaid";
}
function isCode(token: Token) {
  return token.type === "fence" || token.type === "code_block";
}

function renderCode(
  token: Token,
  masked: boolean,
  x: number,
  y: number,
  width: number,
  ink: Ink,
  appearance: "light" | "dark",
) {
  const language = token.info.trim().split(/\s/)[0] ?? "";
  const content = token.content.trimEnd();
  const runs = masked ? [{ text: content, code: true }] : syntaxRuns(content, language, appearance);
  const rendered = textLines(runs, x + 12, y + 26, width - 24, 17, ink);
  return {
    svg: `<g data-code-language="${escapeSvg(language)}"><rect x="${x}" y="${y}" width="${width}" height="${rendered.height + 22}" rx="6" fill="${ink.code}"/>${rendered.svg}</g>`,
    height: rendered.height + 30,
  };
}

export function renderRichBlock(
  block: ImageBlock,
  x: number,
  y: number,
  width: number,
  ink: Ink,
  appearance: "light" | "dark",
) {
  const tokens = imageMarkdown.parse(block.markdown, {});
  const fragments: string[] = [];
  let cursor = y;
  if (block.type === "table" && !block.masked) {
    const rows = tableRows(tokens);
    const columns = Math.max(1, ...rows.map((row) => row.cells.length));
    const cellWidth = width / columns;
    for (const row of rows) {
      const cells = row.cells.map((runs, index) =>
        textLines(
          runs,
          x + index * cellWidth + 8,
          cursor + 24,
          cellWidth - 16,
          18,
          ink,
          row.header,
        ),
      );
      const height = Math.max(36, ...cells.map((cell) => cell.height + 16));
      row.cells.forEach((_, index) =>
        fragments.push(
          `<rect x="${x + index * cellWidth}" y="${cursor}" width="${cellWidth}" height="${height}" fill="${row.header ? ink.code : "none"}" stroke="${ink.border}"/>${cells[index]!.svg}`,
        ),
      );
      cursor += height;
    }
  } else {
    let heading = false;
    let quote = 0;
    let list = 0;
    for (const token of tokens) {
      if (token.type === "heading_open") heading = true;
      else if (token.type === "heading_close") heading = false;
      else if (token.type === "blockquote_open") quote++;
      else if (token.type === "blockquote_close") quote--;
      else if (token.type === "list_item_open") list++;
      else if (token.type === "list_item_close") list--;
      else if (token.type === "hr") {
        fragments.push(`<path d="M${x} ${cursor + 10}h${width}" stroke="${ink.border}"/>`);
        cursor += 24;
      } else if (isCode(token)) {
        if (isDiagram(token, block.masked)) continue;
        const rendered = renderCode(token, block.masked, x, cursor, width, ink, appearance);
        fragments.push(rendered.svg);
        cursor += rendered.height;
      } else if (token.type === "inline") {
        const offset = quote * 16 + list * 20;
        if (quote)
          fragments.push(
            `<path d="M${x + 4} ${cursor}v30" stroke="${ink.accent}" stroke-width="3"/>`,
          );
        const runs = inlineRuns(token.children ?? []);
        if (list) runs.unshift({ text: "• " });
        const rendered = textLines(
          runs,
          x + offset,
          cursor + (heading ? 28 : 22),
          width - offset,
          heading ? 26 : 20,
          ink,
          heading,
        );
        fragments.push(rendered.svg);
        cursor += rendered.height + 10;
      }
    }
  }
  return {
    svg: `<g data-block-key="${escapeSvg(block.key)}" data-block-type="${escapeSvg(block.type)}">${fragments.join("")}</g>`,
    height: Math.max(28, cursor - y),
  };
}
