import MarkdownIt from "markdown-it";
import type { ImageBlock } from "../../shared/creative.js";
type Token = ReturnType<MarkdownIt["parse"]>[number];

export const imageMarkdown = new MarkdownIt({ html: false, linkify: false, breaks: true });
const validateLink = imageMarkdown.validateLink.bind(imageMarkdown);
imageMarkdown.validateLink = (url) =>
  /^data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+$/.test(url) || validateLink(url);

/** Parser line maps preserve fences, tables and nested list continuations as one mask unit. */
export function imageBlocks(
  id: string,
  text: string,
  maskedKeys: readonly string[] = [],
): ImageBlock[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const tokens = imageMarkdown.parse(lines.join("\n"), {});
  const masks = new Set(maskedKeys);
  const result: ImageBlock[] = [];
  let blockIndex = 0;
  let listIndex = -1;
  let listBlock = -1;
  for (const token of tokens) {
    if (token.level === 0 && /^(bullet|ordered)_list_open$/.test(token.type)) {
      listBlock = blockIndex++;
      listIndex = 0;
    } else if (token.type === "list_item_open" && token.level === 1) {
      append(token, `${id}:b${listBlock}:li${listIndex++}`, "list");
    } else if (token.level === 0 && token.map && token.nesting !== -1 && listIndex === -1) {
      append(
        token,
        `${id}:b${blockIndex++}`,
        token.type.replace(/_open$/, "").replace("fence", "code"),
      );
    } else if (token.level === 0 && /^(bullet|ordered)_list_close$/.test(token.type)) {
      listIndex = -1;
    }
  }
  return result;

  function append(token: Token, key: string, type: string) {
    if (!token.map) return;
    const masked = masks.has(key) || (masks.has(`${id}:b${listBlock}`) && type === "list");
    result.push({
      key,
      type,
      markdown: masked ? "[已遮盖]" : lines.slice(...token.map).join("\n"),
      masked,
    });
  }
}
