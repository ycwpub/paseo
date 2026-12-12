interface Attachment {
  src: string;
  name: string;
  image: boolean;
}
function attachment(value: unknown): Attachment | undefined {
  const record = typeof value === "string" ? { path: value } : value;
  if (!record || typeof record !== "object") return undefined;
  const item = record as Record<string, unknown>;
  const src = item.url ?? item.downloadUrl ?? item.path ?? item.filePath ?? item.uri;
  if (typeof src !== "string") return undefined;
  const name = String(item.name ?? item.filename ?? item.originalName ?? "Attachment");
  const mime = String(item.mimeType ?? item.contentType ?? item.mime ?? "");
  return {
    src,
    name,
    image:
      mime.startsWith("image/") ||
      /\.(?:png|jpe?g|gif|webp|svg)(?:[?#]|$)/i.test(src) ||
      src.startsWith("data:image/"),
  };
}

/** Only actual attachment records and explicit source-supported prompt directives. */
export function recordedImages(item: Record<string, unknown>, text: string): Attachment[] {
  let records: unknown[] = [];
  if (Array.isArray(item.attachments)) records = item.attachments;
  else if (item.attachment) records = [item.attachment];
  const result = records.flatMap((value) => {
    const found = attachment(value);
    return found?.image ? [found] : [];
  });
  if (item.type !== "user_message") return result;
  for (const line of text.split("\n")) {
    const match = /^(?:\/file|\[(文件|图片|附件)\])\s+(.+)$/.exec(line.trim());
    if (!match || /!\[[^\]]*\]\([^)]+\)/.test(match[2]!)) continue;
    const found = attachment({
      path: match[2]!.trim(),
      ...(match[1] === "图片" ? { mimeType: "image/unknown" } : {}),
    });
    if (found?.image && !result.some((entry) => entry.src === found.src)) result.push(found);
  }
  return result;
}
