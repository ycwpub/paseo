import { createHash } from "node:crypto";

export type ProgressPlugin = "bamboo" | "argos";
export type JsonObject = Record<string, unknown>;
export const object = (value: unknown): JsonObject =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as JsonObject) : {};
export const digest = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
export function publishedWikiUrl(value: unknown): string | null {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^https:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\/wiki\/[a-zA-Z0-9_-]+$/u.test(
      value,
    )
  )
    return null;
  return value;
}
