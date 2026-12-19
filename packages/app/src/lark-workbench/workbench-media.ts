import type { LarkWorkbenchSendImage } from "@getpaseo/protocol/channel/lark/workbench-types";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { readDesktopFileBytes } from "@/attachments/selected-file";

export interface WorkbenchLinkSegment {
  text: string;
  url?: string;
}

const URL_PATTERN = /https?:\/\/[^\s<>"']+/giu;
const TRAILING_PUNCTUATION = /[),.;:!?，。；：！？）】》]+$/u;

export function splitWorkbenchLinks(text: string): WorkbenchLinkSegment[] {
  const segments: WorkbenchLinkSegment[] = [];
  let cursor = 0;
  for (const match of text.matchAll(URL_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) segments.push({ text: text.slice(cursor, index) });
    let url = match[0];
    const trailing = url.match(TRAILING_PUNCTUATION)?.[0] ?? "";
    if (trailing) url = url.slice(0, -trailing.length);
    if (url) segments.push({ text: url, url });
    if (trailing) segments.push({ text: trailing });
    cursor = index + match[0].length;
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor) });
  return segments.length ? segments : [{ text }];
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === "function") {
    let binary = "";
    const chunk = 0x8000;
    for (let index = 0; index < bytes.length; index += chunk) {
      binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
    }
    return btoa(binary);
  }
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const a = bytes[index] ?? 0;
    const b = bytes[index + 1] ?? 0;
    const c = bytes[index + 2] ?? 0;
    output += alphabet[a >> 2];
    output += alphabet[((a & 3) << 4) | (b >> 4)];
    output += index + 1 < bytes.length ? alphabet[((b & 15) << 2) | (c >> 6)] : "=";
    output += index + 2 < bytes.length ? alphabet[c & 63] : "=";
  }
  return output;
}

function dataUrlToBase64(dataUrl: string): { base64: string; mimeType?: string } {
  const match = dataUrl.match(/^data:([^;,]+)?(?:;base64)?,(.*)$/su);
  if (!match) throw new Error("无法读取所选图片。");
  return { base64: match[2] ?? "", mimeType: match[1] };
}

async function fileUriBytes(uri: string): Promise<Uint8Array> {
  try {
    const response = await fetch(uri);
    if (response.ok) return new Uint8Array(await response.arrayBuffer());
  } catch {
    /* Desktop paths may not be fetchable; fall through to desktop file reading. */
  }
  if (uri.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(uri)) {
    return await readDesktopFileBytes(uri);
  }
  throw new Error("无法读取所选图片，请重新选择。");
}

export async function pickedImageToSendImage(
  input: PickedImageAttachmentInput,
): Promise<LarkWorkbenchSendImage> {
  const source = input.source;
  if (source.kind === "data_url") {
    const { base64, mimeType } = dataUrlToBase64(source.dataUrl);
    return {
      dataBase64: base64,
      mimeType: input.mimeType || mimeType || "image/png",
      ...(input.fileName ? { fileName: input.fileName } : {}),
    };
  }
  const bytes =
    source.kind === "blob"
      ? new Uint8Array(await source.blob.arrayBuffer())
      : await fileUriBytes(source.uri);
  if (!bytes.length) throw new Error("所选图片内容为空。");
  if (bytes.length > 10 * 1024 * 1024) throw new Error("图片超过 10MB，无法发送。");
  return {
    dataBase64: bytesToBase64(bytes),
    mimeType: input.mimeType || "image/png",
    ...(input.fileName ? { fileName: input.fileName } : {}),
  };
}
