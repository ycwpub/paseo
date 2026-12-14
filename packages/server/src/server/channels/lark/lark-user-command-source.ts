import { z } from "zod";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

export function personalCommandHuman(raw: Record<string, unknown>): boolean {
  return raw.senderChatterType === 1 || (raw.senderChatterType !== 2 && raw.fromType === 1);
}
const ResourceSchema = z.object({
  type: z.enum(["image", "file", "video"]),
  key: z.string().min(1),
  name: z.string().default("attachment"),
  url: z.string().optional(),
});
type ResourceType = z.infer<typeof ResourceSchema>["type"];
function childResourceType(
  key: string,
  object: Record<string, unknown>,
  hint?: ResourceType,
): ResourceType | undefined {
  if (key === "image" || (key === "property" && object.tag === 2)) return "image";
  if (key === "file") return "file";
  if (key === "media") return "video";
  return hint;
}
function parseResource(object: Record<string, unknown>, hint?: ResourceType) {
  let type = object.type ?? hint;
  if (!type && object.imageKey) type = "image";
  if (!type && object.fileKey) type = "file";
  const urls = object.secureUrls ?? object.urls;
  return ResourceSchema.safeParse({
    type,
    key: object.key ?? object.imageKey ?? object.fileKey ?? object.token,
    name: object.name ?? object.fileName,
    url: object.url ?? (Array.isArray(urls) ? urls[0] : urls),
  });
}
export function personalCommandResources(
  message: LarkIncomingMessage,
): z.infer<typeof ResourceSchema>[] {
  const found = new Map<string, z.infer<typeof ResourceSchema>>();
  let nodes = 0;
  function visit(value: unknown, depth: number, hint?: "image" | "file" | "video") {
    if (++nodes > 4096 || depth > 32 || !value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1, hint);
      return;
    }
    const object = value as Record<string, unknown>;
    const resource = parseResource(object, hint);
    if (resource.success) {
      const key = `${resource.data.type}:${resource.data.key}`;
      found.set(key, { ...found.get(key), ...resource.data });
    }
    for (const [key, item] of Object.entries(object))
      visit(item, depth + 1, childResourceType(key, object, hint));
  }
  if (typeof message.raw.content === "string" && message.raw.content.length <= 256 * 1024) {
    try {
      visit(JSON.parse(message.raw.content), 0);
    } catch {
      /* Invalid retained bodies are not attachment authority. */
    }
  }
  visit(message.raw, 0);
  return [...found.values()];
}
