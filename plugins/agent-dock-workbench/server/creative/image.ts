import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import QRCode from "qrcode";
import type { z } from "zod";
import {
  imageStyleSchema,
  type imageEntrySchema,
  type ImageOptions,
} from "../../shared/creative.js";
import { imageBlocks } from "./markdown.js";
import { maskImageText, redactValue } from "./trace.js";
import { escapeSvg as escape, renderRichBlock } from "./rich-image.js";
import { ImageAssets } from "./image-assets.js";

export function prepareImageStyle(
  input: z.input<typeof imageStyleSchema>,
  options: ImageOptions,
  secrets: string[],
) {
  const style = imageStyleSchema.parse(input);
  return { ...style, title: maskImageText(redactValue(style.title, { secrets }).value, options) };
}

export async function renderTraceImage(
  entries: z.infer<typeof imageEntrySchema>[],
  input: z.input<typeof imageStyleSchema>,
  directory: string,
  assetsContext?: {
    roots: string[];
    sourceEntries: z.infer<typeof imageEntrySchema>[];
    resourceDirectory?: string;
  },
) {
  const style = imageStyleSchema.parse(input);
  if (
    !entries.length ||
    entries.length > 200 ||
    entries.reduce((size, entry) => size + entry.text.length, 0) > 100000
  )
    throw new Error("IMAGE_CONTENT_LIMIT");
  const dark = style.appearance === "dark",
    bg = dark ? "#18181b" : "#ffffff",
    fg = dark ? "#fafafa" : "#18181b",
    muted = dark ? "#d4d4d8" : "#52525b",
    bubble = dark ? "#27272a" : "#f4f4f5";
  const width = style.width,
    fragments: string[] = [];
  const assets = new ImageAssets(
    assetsContext?.roots ?? [],
    style.appearance,
    assetsContext?.resourceDirectory,
  );
  try {
    let y = 80;
    fragments.push(
      `<text x="32" y="44" fill="${fg}" font-size="24" font-weight="bold">${escape(style.title)}</text>`,
    );
    for (const entry of entries) {
      const { body, contentHeight } = await renderEntryBody(
        entry,
        style,
        y,
        assets,
        assetsContext?.sourceEntries,
      );
      const height = contentHeight + (style.hideSender ? 24 : 52);
      if (y + height > 16000 || width * (y + height + 80) > 20000000)
        throw new Error("IMAGE_DIMENSION_LIMIT");
      fragments.push(
        `<rect x="24" y="${y}" width="${width - 48}" height="${height}" rx="12" fill="${bubble}"/>`,
      );
      const sender = { user_message: "用户", assistant_message: "助手" }[entry.kind] ?? "活动";
      if (!style.hideSender)
        fragments.push(
          `<text x="40" y="${y + 24}" fill="${muted}" font-size="14">${escape(sender)} · ${escape(entry.id)}</text>`,
        );
      fragments.push(...body);
      y += height + 16;
    }
    if (style.showFooter) {
      const footer = renderFooter(width, y, fg, muted);
      fragments.push(footer.svg);
      y += footer.height;
    }
    const height = y + 24;
    checkDimensions(width, height);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${bg}"/><g font-family="sans-serif">${fragments.join("")}</g></svg>`;
    const png = await sharp(Buffer.from(svg), { limitInputPixels: 20000000 }).png().toBuffer();
    if (png.length > 8 * 1024 * 1024) throw new Error("IMAGE_FILE_LIMIT");
    const filename = `trace-${randomUUID()}.png`;
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, filename);
    await writeFile(file, png, { mode: 0o600 });
    return { pngBase64: png.toString("base64"), path: file, filename, width, height, svg };
  } finally {
    await assets.close();
  }
}

function checkDimensions(width: number, height: number) {
  if (height > 16000 || width * height > 20000000) throw new Error("IMAGE_DIMENSION_LIMIT");
}

function renderFooter(width: number, y: number, fg: string, muted: string) {
  const qr = QRCode.create("https://paseo.sh", { errorCorrectionLevel: "M" });
  const moduleSize = 2,
    qrWidth = (qr.modules.size + 8) * moduleSize;
  const x = width - qrWidth - 32;
  const fragments = [
    `<g data-footer-qr="https://paseo.sh"><rect x="${x}" y="${y}" width="${qrWidth}" height="${qrWidth}" fill="#ffffff"/>`,
  ];
  for (let row = 0; row < qr.modules.size; row++)
    for (let column = 0; column < qr.modules.size; column++) {
      if (qr.modules.get(row, column))
        fragments.push(
          `<rect data-qr-module="true" x="${x + (column + 4) * moduleSize}" y="${y + (row + 4) * moduleSize}" width="${moduleSize}" height="${moduleSize}" fill="#111113"/>`,
        );
    }
  fragments.push(
    `</g><text x="32" y="${y + 24}" fill="${fg}" font-size="16">paseo.sh</text>`,
    `<text x="32" y="${y + 48}" fill="${muted}" font-size="14">Paseo · 分享前请复核脱敏内容</text>`,
  );
  return { svg: fragments.join(""), height: Math.max(64, qrWidth) + 12 };
}

async function renderEntryBody(
  entry: z.infer<typeof imageEntrySchema>,
  style: z.infer<typeof imageStyleSchema>,
  y: number,
  assets: ImageAssets,
  sourceEntries: z.infer<typeof imageEntrySchema>[] = [],
) {
  const dark = style.appearance === "dark";
  const ink = {
    fg: dark ? "#fafafa" : "#18181b",
    muted: dark ? "#d4d4d8" : "#52525b",
    code: dark ? "#111114" : "#e4e4e7",
    border: dark ? "#52525b" : "#a1a1aa",
    accent: dark ? "#a5b4fc" : "#4338ca",
  };
  const body: string[] = [];
  let contentHeight = 0;
  const sourceBlocks = sourceEntries.find((source) => source.id === entry.id)?.blocks ?? [];
  for (const block of entry.blocks ?? imageBlocks(entry.id, entry.text)) {
    const pictures = await assets.forBlock(
      block,
      sourceBlocks.find((source) => source.key === block.key),
    );
    const start = y + (style.hideSender ? 12 : 40);
    const rendered = renderRichBlock(
      block,
      40,
      start + contentHeight,
      style.width - 80,
      ink,
      style.appearance,
    );
    contentHeight += rendered.height + 6;
    body.push(rendered.svg);
    for (const picture of pictures) {
      const scale = Math.min(1, (style.width - 80) / picture.width);
      const width = Math.round(picture.width * scale),
        height = Math.round(picture.height * scale);
      body.push(
        `<image x="40" y="${start + contentHeight}" width="${width}" height="${height}" href="data:image/png;base64,${picture.png.toString("base64")}"${picture.mermaid ? ' data-mermaid="true"' : ""}/>`,
      );
      contentHeight += height + 12;
    }
  }
  return { body, contentHeight };
}
