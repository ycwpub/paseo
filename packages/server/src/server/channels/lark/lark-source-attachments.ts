import type pino from "pino";
import { createHash } from "node:crypto";
import path from "node:path";
import type { Readable } from "node:stream";
import type {
  AgentPromptContentBlock,
  AgentPromptInput,
  UploadedImage,
} from "@getpaseo/protocol/agent-types";
import { writePrivateBinaryAtomic } from "../async-storage.js";
import { preprocessImages } from "../../agent/preprocess-image.js";
import { readImageDimensions } from "../../agent/image-dimensions.js";
import { safeLarkTransportError } from "./lark-sdk-logger.js";
import type { LarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import {
  normalizeLarkApiMessage,
  type LarkAttachmentHint,
  type LarkMessageResource,
  type NormalizedLarkMessageEvent,
} from "./lark-message-format.js";

const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_TOTAL_BYTES = 40 * 1024 * 1024;
const MAX_RESOURCES = 16;
const RESOURCE_TIMEOUT_MS = 15_000;

class LarkAttachmentReadError extends Error {}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function imageMime(bytes: Buffer): string | undefined {
  if (bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return "image/png";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  )
    return "image/webp";
  return undefined;
}

async function readAttachment(stream: Readable, remaining: number): Promise<Buffer> {
  const timer = setTimeout(
    () => stream.destroy(new LarkAttachmentReadError("附件读取超时（15 秒）")),
    RESOURCE_TIMEOUT_MS,
  );
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
      size += bytes.byteLength;
      if (size > MAX_ATTACHMENT_BYTES || size > remaining) {
        throw new LarkAttachmentReadError("附件超过读取上限（单个 20 MiB，消息合计 40 MiB）");
      }
      chunks.push(bytes);
    }
    if (!size) throw new LarkAttachmentReadError("附件内容为空");
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    stream.destroy();
  }
}

function expectsImages(event: NormalizedLarkMessageEvent): boolean {
  return (
    event.messageType === "image" ||
    (event.resources ?? []).some((resource) => resource.type === "image") ||
    /\[(?:图片|image)\s*\d*\]/iu.test(event.text)
  );
}

export interface LarkSourceAttachmentStatus {
  type: LarkMessageResource["type"];
  key: string;
  status: "downloaded" | "failed";
  error?: string;
}
export interface PreparedLarkSourceAttachments {
  event: NormalizedLarkMessageEvent;
  attachments: LarkAttachmentHint[];
  images: AgentPromptContentBlock[];
  statuses: LarkSourceAttachmentStatus[];
  uploadedImages: UploadedImage[];
}
export interface PrepareLarkSourceAttachmentsInput {
  paseoHome: string;
  config: StoredLarkChannelConfig;
  adapter: LarkChannelClientAdapter;
  event: NormalizedLarkMessageEvent;
  logger: pino.Logger;
  userIdentity?: { openId: string; getAccessToken(): Promise<string> };
  onSourceResolved?(event: NormalizedLarkMessageEvent): Promise<void>;
}

async function resolveSourceEvent(
  input: PrepareLarkSourceAttachmentsInput,
): Promise<NormalizedLarkMessageEvent> {
  let event = input.event;
  // Resolve the same authorized identity before any source read, even when a
  // prior invocation left bytes in the cache. Never fall back to bot credentials.
  const token = input.userIdentity ? await input.userIdentity.getAccessToken() : null;
  if (input.userIdentity && !event.resources?.length && expectsImages(event)) {
    if (!input.adapter.getMessageAsUser) throw new Error("飞书源消息读取不可用");
    const raw = await input.adapter.getMessageAsUser(input.config, event.messageId, token!);
    const hydrated = normalizeLarkApiMessage(raw, event.chatId);
    if (!hydrated) throw new Error("飞书源消息不可用，无法读取图片");
    if (
      hydrated.messageId !== event.messageId ||
      hydrated.chatId !== event.chatId ||
      (hydrated.openId && event.openId && hydrated.openId !== event.openId)
    )
      throw new Error("飞书源消息身份不匹配");
    event = {
      ...event,
      ...hydrated,
      eventId: event.eventId,
      chatType: event.chatType,
      openId: hydrated.openId ?? event.openId,
      unionId: hydrated.unionId ?? event.unionId,
      displayName: hydrated.displayName || event.displayName,
      topicName: event.topicName || hydrated.topicName,
      createTime: hydrated.createTime ?? event.createTime,
    };
  }
  return event;
}

async function openSourceResource(
  input: PrepareLarkSourceAttachmentsInput,
  event: NormalizedLarkMessageEvent,
  resource: LarkMessageResource,
): Promise<Readable> {
  const apiType = resource.type === "video" ? "file" : resource.type;
  if (input.userIdentity) {
    if (!input.adapter.downloadResourceAsUser)
      throw new LarkAttachmentReadError("用户身份附件读取不可用");
    return input.adapter.downloadResourceAsUser(
      input.config,
      event.messageId,
      resource.key,
      apiType,
      await input.userIdentity.getAccessToken(),
    );
  }
  if (!input.adapter.downloadResource) throw new LarkAttachmentReadError("机器人附件读取不可用");
  return input.adapter.downloadResource(input.config, event.messageId, resource.key, apiType);
}

function validateSourceImage(
  input: PrepareLarkSourceAttachmentsInput,
  resource: LarkMessageResource,
  bytes: Buffer,
): string | undefined {
  if (resource.type !== "image") return undefined;
  const mimeType = imageMime(bytes);
  if (!mimeType) throw new LarkAttachmentReadError("图片格式不支持（仅支持 PNG、JPEG、GIF、WebP）");
  if (!input.userIdentity) return mimeType;
  // Keep originals within the receiving bot's image upload limits.
  if (bytes.length > 10_000_000)
    throw new LarkAttachmentReadError("图片无法转发：飞书图片上传上限为 10 MB，请压缩图片后重试");
  const dimensions = readImageDimensions(bytes);
  const maxDimension = mimeType === "image/gif" ? 2000 : 12000;
  if (!dimensions || dimensions.width > maxDimension || dimensions.height > maxDimension)
    throw new LarkAttachmentReadError(
      `图片无法转发：飞书${mimeType === "image/gif" ? " GIF" : ""}图片分辨率上限为 ${maxDimension} × ${maxDimension}，请缩小图片后重试`,
    );
  return mimeType;
}

async function saveSourceResource(
  input: PrepareLarkSourceAttachmentsInput,
  result: PreparedLarkSourceAttachments,
  resource: LarkMessageResource,
  bytes: Buffer,
): Promise<void> {
  const mimeType = validateSourceImage(input, resource, bytes);
  const name = path
    .basename(resource.name)
    .replace(/[\\/:*?"<>|\p{Cc}]/gu, "_")
    .slice(0, 120)
    .trim();
  const filePath = path.join(
    input.paseoHome,
    // The durable Agent queue only accepts image paths below uploads.
    "uploads",
    "lark-attachments",
    digest(`${input.config.appId ?? ""}:${input.userIdentity?.openId ?? "bot"}`),
    digest(result.event.messageId),
    `${digest(resource.key)}-${name || "attachment.bin"}`,
  );
  await writePrivateBinaryAtomic(filePath, bytes);
  result.attachments.push({
    type: resource.type,
    path: filePath,
    ...(mimeType ? { mimeType } : {}),
  });
  if (mimeType) {
    result.images.push({ type: "image", data: bytes.toString("base64"), mimeType });
    result.uploadedImages.push({
      id: `lark_${digest(filePath)}`,
      path: filePath,
      fileName: name || "attachment.bin",
      mimeType,
      size: bytes.length,
    });
  }
}

export async function prepareLarkSourceAttachments(
  input: PrepareLarkSourceAttachmentsInput,
): Promise<PreparedLarkSourceAttachments> {
  const event = await resolveSourceEvent(input);
  const resources = event.resources ?? [];
  await input.onSourceResolved?.(event);
  if (input.userIdentity && expectsImages(event) && !resources.some((r) => r.type === "image"))
    throw new Error("飞书源消息图片资源不可用");
  if (resources.length > MAX_RESOURCES) throw new Error("飞书消息附件超过 16 个读取上限");
  const result: PreparedLarkSourceAttachments = {
    event,
    attachments: [],
    images: [],
    statuses: [],
    uploadedImages: [],
  };
  let totalBytes = 0;
  for (const resource of resources) {
    try {
      const stream = await openSourceResource(input, event, resource);
      const bytes = await readAttachment(stream, MAX_TOTAL_BYTES - totalBytes);
      totalBytes += bytes.length;
      await saveSourceResource(input, result, resource, bytes);
      result.statuses.push({ type: resource.type, key: resource.key, status: "downloaded" });
    } catch (error) {
      const failure =
        error instanceof LarkAttachmentReadError
          ? error.message
          : safeLarkTransportError(error).message;
      result.statuses.push({
        type: resource.type,
        key: resource.key,
        status: "failed",
        error: failure,
      });
      input.logger.info(
        { messageId: event.messageId, type: resource.type, error: failure },
        "Lark attachment download failed",
      );
      if (input.userIdentity && resource.type === "image")
        throw new Error(`飞书图片读取失败：${failure}`, { cause: error });
    }
  }
  const modelImages = await preprocessImages({
    images: result.images.filter((block) => block.type === "image"),
    logger: input.logger,
  });
  result.images = (modelImages ?? []).map((image) => ({
    type: "image",
    data: image.data,
    mimeType: image.mimeType,
  }));
  return result;
}

export function withLarkImagePrompt(
  prompt: string,
  images: AgentPromptContentBlock[],
): AgentPromptInput {
  return images.length ? [{ type: "text", text: prompt }, ...images] : prompt;
}
