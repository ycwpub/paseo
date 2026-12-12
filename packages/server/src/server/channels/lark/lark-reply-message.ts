import MarkdownIt from "markdown-it";
import type Token from "markdown-it/lib/token.mjs";
import type { LarkMessagePayload } from "./lark-transport-types.js";

const markdown = new MarkdownIt({ html: false });
const MAX_TEXT_CHARS = 3000;
const MAX_POST_BYTES = 16_000;
const mentionPattern = /<at\s+user_id="([^"]+)"\s*>[^<]*<\/at>/giu;
type PostElement =
  | { tag: "text"; text: string; style?: string[] }
  | { tag: "a"; text: string; href: string; style?: string[] }
  | { tag: "at"; user_id: string };

function listPrefix(list: { ordered: boolean; next: number } | undefined): string {
  return list?.ordered ? `${list.next++}. ` : "• ";
}

function splitText(text: string): string[] {
  const parts: string[] = [];
  let chunk = "";
  const append = (part: string) => {
    if (part.length > MAX_TEXT_CHARS) throw new Error("飞书 @ 标记过长，无法发送普通消息");
    if (chunk.length + part.length > MAX_TEXT_CHARS) {
      parts.push(chunk);
      chunk = "";
    }
    chunk += part;
  };
  let offset = 0;
  for (const mention of text.matchAll(mentionPattern)) {
    for (const char of text.slice(offset, mention.index)) append(char);
    append(mention[0]);
    offset = mention.index + mention[0].length;
  }
  for (const char of text.slice(offset)) append(char);
  if (chunk) parts.push(chunk);
  return parts;
}

function postContent(rows: PostElement[][]): string {
  return JSON.stringify({ zh_cn: { title: "", content: rows } });
}

function splitPost(rows: PostElement[][]): LarkMessagePayload[] {
  const messages: LarkMessagePayload[] = [];
  let current: PostElement[][] = [[]];
  const flush = () => {
    if (current.some((row) => row.length))
      messages.push({ msgType: "post", content: postContent(current) });
    current = [[]];
  };
  for (const row of rows) {
    if (current.at(-1)!.length) current.push([]);
    for (const element of row) {
      const fragments =
        element.tag === "at"
          ? [element]
          : splitText(element.text).map((text) => Object.assign({}, element, { text }));
      for (const fragment of fragments) {
        const candidate = current.map((line) => [...line]);
        candidate.at(-1)!.push(fragment);
        if (Buffer.byteLength(postContent(candidate)) > MAX_POST_BYTES) flush();
        current.at(-1)!.push(fragment);
        if (Buffer.byteLength(postContent(current)) > MAX_POST_BYTES)
          throw new Error("飞书富文本元素过长，无法发送普通消息");
      }
    }
  }
  flush();
  return messages;
}

/** Ordinary answers never become cards merely because they contain Markdown or are long. */
export function buildLarkReplyMessages(input: string): LarkMessagePayload[] {
  const text = input.trim();
  if (!text) return [];
  let marker = "\uE000";
  while (text.includes(marker)) marker += "\uE000";
  const mentions: string[] = [];
  const originals: string[] = [];
  const protectedText = text.replace(mentionPattern, (match, id: string) => {
    mentions.push(id);
    originals.push(match);
    return `${marker}${mentions.length - 1}\uE001`;
  });
  const tokens = markdown.parse(protectedText, {});
  const rich = tokens.some(
    (token) =>
      [
        "heading_open",
        "fence",
        "code_block",
        "bullet_list_open",
        "ordered_list_open",
        "blockquote_open",
        "table_open",
        "hr",
      ].includes(token.type) ||
      token.children?.some((child) =>
        ["strong_open", "em_open", "s_open", "link_open", "image", "code_inline"].includes(
          child.type,
        ),
      ),
  );
  if (!rich)
    return splitText(text).map((chunk) => ({
      msgType: "text",
      content: JSON.stringify({ text: chunk }),
    }));
  return splitPost(renderPostTokens(tokens, marker, mentions, originals));
}

function renderPostTokens(
  tokens: Token[],
  marker: string,
  mentions: string[],
  originals: string[],
): PostElement[][] {
  const restoreLiteral = (value: string) => {
    const [first, ...pieces] = value.split(marker);
    return (
      first +
      pieces
        .map((piece) => {
          const end = piece.indexOf("\uE001");
          const original = originals[Number(piece.slice(0, end))];
          return end >= 0 && original !== undefined
            ? original + piece.slice(end + 1)
            : marker + piece;
        })
        .join("")
    );
  };
  const rows: PostElement[][] = [];
  let tableRow: PostElement[] | undefined;
  const appendRow = (elements: PostElement[]) => {
    if (tableRow) {
      if (tableRow.length) tableRow.push({ tag: "text", text: " | " });
      tableRow.push(...elements);
    } else rows.push(elements);
  };
  let heading = false;
  let quote = false;
  let prefix = "";
  const lists: Array<{ ordered: boolean; next: number }> = [];
  const inline = (children: Token[]): PostElement[] => {
    const elements: PostElement[] = [];
    const styles: string[] = heading ? ["bold"] : [];
    let href: string | undefined;
    const append = (value: string) => {
      // Markers were chosen outside the source alphabet; user text cannot impersonate an @.
      const pieces = value.split(marker);
      const addText = (part: string) => {
        if (!part) return;
        const style = styles.length ? { style: [...new Set(styles)] } : {};
        elements.push(
          href ? { tag: "a", text: part, href, ...style } : { tag: "text", text: part, ...style },
        );
      };
      addText(pieces[0]!);
      for (const piece of pieces.slice(1)) {
        const end = piece.indexOf("\uE001");
        if (end < 0) {
          addText(marker + piece);
          continue;
        }
        const id = mentions[Number(piece.slice(0, end))];
        if (id !== undefined) elements.push({ tag: "at", user_id: id });
        else addText(marker + piece.slice(0, end + 1));
        addText(piece.slice(end + 1));
      }
    };
    for (const token of children) {
      if (token.type === "strong_open") styles.push("bold");
      else if (token.type === "em_open") styles.push("italic");
      else if (token.type === "s_open") styles.push("lineThrough");
      else if (["strong_close", "em_close", "s_close"].includes(token.type)) styles.pop();
      else if (token.type === "link_open") href = token.attrGet("href") ?? undefined;
      else if (token.type === "link_close") href = undefined;
      else if (["softbreak", "hardbreak"].includes(token.type)) append("\n");
      else if (token.type === "image") {
        const source = token.attrGet("src");
        if (source) elements.push({ tag: "a", text: token.content || "图片", href: source });
      } else if (token.type === "code_inline")
        elements.push({ tag: "text", text: restoreLiteral(token.content) });
      else append(token.content);
    }
    return elements;
  };
  for (const token of tokens) {
    if (token.type === "tr_open") {
      tableRow = [];
      rows.push(tableRow);
      continue;
    }
    if (token.type === "tr_close") {
      tableRow = undefined;
      continue;
    }
    if (token.type === "heading_open") heading = true;
    else if (token.type === "heading_close") heading = false;
    else if (token.type === "blockquote_open") quote = true;
    else if (token.type === "blockquote_close") quote = false;
    else if (["bullet_list_open", "ordered_list_open"].includes(token.type))
      lists.push({
        ordered: token.type === "ordered_list_open",
        next: Number(token.attrGet("start") ?? 1),
      });
    else if (["bullet_list_close", "ordered_list_close"].includes(token.type)) lists.pop();
    else if (token.type === "list_item_open") {
      prefix = listPrefix(lists.at(-1));
    } else if (token.type === "inline") {
      appendRow([
        ...(prefix || quote ? [{ tag: "text" as const, text: prefix || "› " }] : []),
        ...inline(token.children ?? []),
      ]);
      prefix = "";
    } else if (["fence", "code_block"].includes(token.type))
      rows.push([{ tag: "text", text: restoreLiteral(token.content) }]);
    else if (token.type === "hr") rows.push([{ tag: "text", text: "────────" }]);
  }
  return rows;
}
