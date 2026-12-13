import type { AssistantShareView } from "../../../../protocol/src/personal-experience.js";

function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let rest = paragraph;
    while (rest.length > width) {
      let cut = rest.lastIndexOf(" ", width);
      if (cut <= 0) cut = width;
      lines.push(rest.slice(0, cut));
      rest = rest.slice(cut).trimStart();
    }
    lines.push(rest || " ");
  }
  return lines.length ? lines : [" "];
}
const width = 1200;
const padding = 64;
const lineHeight = 34;
const roleColors: Record<AssistantShareView["replies"][number]["role"], string> = {
  user: "#285e47",
  assistant: "#263247",
};
const roleLabels: Record<AssistantShareView["replies"][number]["role"], string> = {
  user: "You",
  assistant: "Assistant",
};
// Self-contained SVG share image: no external fonts, styles, scripts or image requests.
export function renderAssistantShareSvg(view: AssistantShareView): string {
  const body: string[] = [];
  let y = padding + 72;
  body.push(
    `<text x="${padding}" y="${padding + 8}" font-family="system-ui,sans-serif" font-size="34" font-weight="600" fill="#232b36">${escapeXml(view.title)}</text>`,
  );
  body.push(
    `<text x="${padding}" y="${padding + 40}" font-family="system-ui,sans-serif" font-size="20" fill="#526078">Immutable share snapshot - expires ${new Date(view.expiresAt).toISOString()}</text>`,
  );
  for (const reply of view.replies) {
    const color = roleColors[reply.role] ?? "#263247";
    const label = roleLabels[reply.role] ?? reply.role;
    body.push(
      `<text x="${padding}" y="${y}" font-family="system-ui,sans-serif" font-size="20" font-weight="700" fill="${color}">${escapeXml(label)}</text>`,
    );
    y += lineHeight;
    for (const line of wrap(reply.text, 96)) {
      body.push(
        `<text x="${padding}" y="${y}" font-family="system-ui,sans-serif" font-size="22" fill="#232b36">${escapeXml(line)}</text>`,
      );
      y += lineHeight;
    }
    y += 16;
  }
  const height = Math.max(240, y + padding / 2);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">`,
    `<rect width="100%" height="100%" fill="#f5f4f0"/>`,
    `<rect x="24" y="24" width="${width - 48}" height="${height - 48}" rx="20" fill="#ffffff" stroke="#d8ddd7"/>`,
    ...body,
    "</svg>",
  ].join("");
}
