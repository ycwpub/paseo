import type { AgentTimelineItem } from "../agent/agent-sdk-types.js";
import type { AgentShareMessage, AgentShareSnapshot } from "./agent-share-store.js";
import sharp from "sharp";

const SVG_WIDTH = 1080;
const SVG_PADDING = 56;
const SVG_LINE_HEIGHT = 30;
const SVG_TEXT_WIDTH = 58;
const MAX_PNG_DIMENSION = 32_767;

function escapeMarkup(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function toolStatusLabel(status: "running" | "completed" | "failed" | "canceled"): string {
  switch (status) {
    case "running":
      return "执行中";
    case "completed":
      return "已完成";
    case "failed":
      return "失败";
    case "canceled":
      return "已取消";
  }
}

function redactShareText(value: string): string {
  return value
    .replace(/(authorization\s*:\s*bearer\s+)[^\s]+/giu, "$1[REDACTED]")
    .replace(
      /((?:access[_-]?token|refresh[_-]?token|token|password|secret|api[_-]?key|cookie)\s*[:=]\s*)[^\s&]+/giu,
      "$1[REDACTED]",
    );
}

export interface AgentShareTimelineEntry {
  timestamp: string;
  item: AgentTimelineItem;
}

export interface AgentShareRenderOptions {
  includeDetails?: boolean;
}

function rowToShareMessage(
  row: AgentShareTimelineEntry,
  options: AgentShareRenderOptions,
  isFinalAssistant: boolean,
): AgentShareMessage | null {
  const { item } = row;
  switch (item.type) {
    case "user_message":
      return { role: "user", text: item.text, timestamp: row.timestamp };
    case "assistant_message":
      if (!isFinalAssistant) {
        if (!options.includeDetails) return null;
        return { role: "reasoning", text: item.text, timestamp: row.timestamp };
      }
      return { role: "assistant", text: item.text, timestamp: row.timestamp };
    case "reasoning":
      if (!options.includeDetails) return null;
      return { role: "reasoning", text: item.text, timestamp: row.timestamp };
    case "tool_call":
      if (!options.includeDetails) return null;
      return {
        role: "tool",
        text: `工具：${item.name}\n状态：${toolStatusLabel(item.status)}`,
        timestamp: row.timestamp,
      };
    case "error":
      if (!options.includeDetails) return null;
      return { role: "error", text: item.message, timestamp: row.timestamp };
    case "todo":
      if (!options.includeDetails) return null;
      return {
        role: "tool",
        text: `任务列表\n${item.items.map((task) => `${task.completed ? "✓" : "○"} ${task.text}`).join("\n")}`,
        timestamp: row.timestamp,
      };
    case "compaction":
    case "plugin":
    case "provider_switch":
      return null;
    case "notification":
      if (!options.includeDetails) return null;
      return {
        role: item.level === "error" ? "error" : "tool",
        text: item.message,
        timestamp: row.timestamp,
      };
  }
}

export function buildAgentShareMessages(
  rows: readonly AgentShareTimelineEntry[],
  options: AgentShareRenderOptions = {},
): AgentShareMessage[] {
  const finalAssistantIndexes = new Set<number>();
  let lastAssistantIndex: number | null = null;
  const markLastAssistant = () => {
    if (lastAssistantIndex !== null) {
      finalAssistantIndexes.add(lastAssistantIndex);
    }
    lastAssistantIndex = null;
  };
  rows.forEach((row, index) => {
    if (row.item.type === "user_message") {
      markLastAssistant();
    } else if (row.item.type === "assistant_message") {
      lastAssistantIndex = index;
    }
  });
  markLastAssistant();

  return rows.flatMap((row, index) => {
    const message = rowToShareMessage(row, options, finalAssistantIndexes.has(index));
    return message && message.text.trim()
      ? [{ ...message, text: redactShareText(message.text) }]
      : [];
  });
}

function roleLabel(role: AgentShareMessage["role"]): string {
  switch (role) {
    case "user":
      return "用户";
    case "assistant":
      return "最终结果";
    case "reasoning":
      return "思考";
    case "tool":
      return "工具";
    case "error":
      return "错误";
  }
}

export function renderAgentShareHtml(snapshot: AgentShareSnapshot): string {
  const messages = snapshot.messages
    .map(
      (message) => `<article class="message ${message.role}">
  <header><strong>${roleLabel(message.role)}</strong><time>${escapeMarkup(message.timestamp)}</time></header>
  <pre>${escapeMarkup(message.text)}</pre>
</article>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex,nofollow,noarchive">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'">
  <title>${escapeMarkup(snapshot.title)}</title>
  <style>
    :root{color-scheme:light dark;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif}
    body{margin:0;background:#f4f5f7;color:#172033}.page{box-sizing:border-box;max-width:920px;margin:0 auto;padding:40px 24px 72px}
    h1{font-size:28px;margin:0 0 8px}.meta{color:#667085;margin-bottom:28px}.readonly{display:inline-block;margin-left:12px;padding:3px 8px;border-radius:999px;background:#e9eef8;color:#344054;font-size:12px}
    .message{border:1px solid #d9dee8;border-radius:14px;background:#fff;padding:18px 20px;margin:14px 0;box-shadow:0 2px 8px rgba(16,24,40,.05)}
    .message.user{background:#edf4ff}.message.reasoning{background:#f6f1ff}.message.tool{background:#f7f8fa}.message.error{border-color:#f5b7b1;background:#fff3f2}
    header{display:flex;justify-content:space-between;gap:16px;color:#475467;font-size:13px}pre{margin:12px 0 0;white-space:pre-wrap;overflow-wrap:anywhere;font:14px/1.65 ui-monospace,SFMono-Regular,Menlo,monospace}
    @media(prefers-color-scheme:dark){body{background:#101318;color:#eef2f8}.message{background:#181d25;border-color:#303846}.message.user{background:#17243a}.message.reasoning{background:#261f36}.message.tool{background:#1c222b}.message.error{background:#351b1d}.meta,header{color:#aab4c3}.readonly{background:#293243;color:#d5dbea}}
  </style>
</head>
<body><main class="page"><h1>${escapeMarkup(snapshot.title)}<span class="readonly">仅供阅读</span></h1><div class="meta">分享于 ${escapeMarkup(snapshot.createdAt)}</div>${messages}</main></body>
</html>`;
}

function characterWidth(character: string): number {
  return (character.codePointAt(0) ?? 0) <= 0xff ? 1 : 2;
}

function wrapText(value: string, maxWidth = SVG_TEXT_WIDTH): string[] {
  const output: string[] = [];
  for (const paragraph of value.replaceAll("\r\n", "\n").split("\n")) {
    if (!paragraph) {
      output.push("");
      continue;
    }
    let line = "";
    let width = 0;
    for (const character of paragraph) {
      const nextWidth = characterWidth(character);
      if (line && width + nextWidth > maxWidth) {
        output.push(line);
        line = "";
        width = 0;
      }
      line += character;
      width += nextWidth;
    }
    output.push(line);
  }
  return output;
}

function svgRoleColor(role: AgentShareMessage["role"]): string {
  switch (role) {
    case "user":
      return "#eaf2ff";
    case "assistant":
      return "#ffffff";
    case "reasoning":
      return "#f4efff";
    case "tool":
      return "#f2f4f7";
    case "error":
      return "#fff0ee";
  }
}

export function renderAgentShareSvg(snapshot: AgentShareSnapshot): string {
  let y = 150;
  const cards: string[] = [];
  for (const message of snapshot.messages) {
    const lines = wrapText(message.text);
    const cardHeight = 84 + Math.max(1, lines.length) * SVG_LINE_HEIGHT;
    const text = lines
      .map(
        (line, index) =>
          `<tspan x="${SVG_PADDING + 24}" dy="${index === 0 ? 0 : SVG_LINE_HEIGHT}">${escapeMarkup(line || " ")}</tspan>`,
      )
      .join("");
    cards.push(`<rect x="${SVG_PADDING}" y="${y}" width="${SVG_WIDTH - SVG_PADDING * 2}" height="${cardHeight}" rx="16" fill="${svgRoleColor(message.role)}" stroke="#d9dee8"/>
<text x="${SVG_PADDING + 24}" y="${y + 30}" font-size="18" font-weight="700" fill="#344054">${roleLabel(message.role)}</text>
<text x="${SVG_WIDTH - SVG_PADDING - 24}" y="${y + 30}" text-anchor="end" font-size="14" fill="#667085">${escapeMarkup(message.timestamp)}</text>
<text x="${SVG_PADDING + 24}" y="${y + 70}" font-size="18" fill="#172033">${text}</text>`);
    y += cardHeight + 20;
  }
  const height = Math.max(260, y + 36);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SVG_WIDTH}" height="${height}" viewBox="0 0 ${SVG_WIDTH} ${height}">
<rect width="100%" height="100%" fill="#f4f5f7"/>
<text x="${SVG_PADDING}" y="64" font-size="32" font-weight="700" fill="#172033">${escapeMarkup(snapshot.title)}</text>
<text x="${SVG_PADDING}" y="102" font-size="15" fill="#667085">Paseo 会话分享 · 仅供阅读 · ${escapeMarkup(snapshot.createdAt)}</text>
${cards.join("\n")}
</svg>`;
}

export async function renderAgentSharePng(snapshot: AgentShareSnapshot): Promise<Buffer> {
  const svg = renderAgentShareSvg(snapshot);
  const heightMatch = svg.match(/<svg[^>]*\sheight="(\d+)"/u);
  const height = heightMatch ? Number(heightMatch[1]) : 0;
  const boundedSvg =
    height > MAX_PNG_DIMENSION
      ? svg.replace(`height="${height}"`, `height="${MAX_PNG_DIMENSION}"`)
      : svg;
  return sharp(Buffer.from(boundedSvg, "utf8")).png().toBuffer();
}
