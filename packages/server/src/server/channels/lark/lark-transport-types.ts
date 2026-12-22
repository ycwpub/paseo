import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkThreadReplyResult } from "./lark-client-adapter.js";

export interface LarkDeliveryTarget {
  botId: string;
  appId: string;
  chatId: string;
  /** Stable caller identity, e.g. agentId:turnId:part. Never mint this on retry. */
  deliveryId: string;
  /** Original inbound message. May differ from a bot acknowledgement used as the reply root. */
  sourceMessageId?: string;
  /** Original chat when a bot answer is delivered into a separate relay chat. */
  sourceChatId?: string;
  replyInThread?: boolean;
}

/** Retained only for automatic publication, never for historical card authorization. */
export interface LarkDeliveryGuard {
  signal?: AbortSignal;
  assertActive(): void;
}

export interface LarkMessagePayload {
  msgType: "text" | "interactive" | "audio" | "file" | "post";
  content: string;
  replyMessageId?: string;
}

export interface LarkSendMessageInput extends LarkMessagePayload {
  chatId: string;
  /** Defaults to chat_id; private bot notifications address a user open_id. */
  receiveIdType?: "chat_id" | "open_id";
  uuid: string;
  inThread?: boolean;
  signal?: AbortSignal;
  replyInThread?: boolean;
}

/** 上传文件到飞书 IM 的输入；file_type 与 SDK im.v1.file.create 保持一致。 */
export interface LarkUploadFileInput {
  fileType: "opus" | "mp4" | "pdf" | "doc" | "xls" | "ppt" | "stream";
  fileName: string;
  file: Buffer;
  duration?: number;
  signal?: AbortSignal;
}

export interface LarkCardAction {
  appId: string;
  chatId: string;
  userOpenId: string;
  /** Trusted only from the official callback operator, never from a button value. */
  userUnionId?: string | null;
  messageId: string;
  value: Record<string, unknown>;
  formValue: Record<string, unknown>;
}

export interface LarkCardActionResult {
  toast: { type: "success" | "error" | "info"; content: string };
  /** Official callback response updates the original message card in place. */
  card?: { type: "raw"; data: Record<string, unknown> };
}

export interface LarkCardEventHandlers {
  onCardAction(action: LarkCardAction): Promise<LarkCardActionResult>;
  onMessageDeleted?(event: LarkMessageDeletedEvent): Promise<void>;
  onReaction?(event: LarkReactionEvent): Promise<void>;
}

export type LarkReactionEvent = Omit<
  import("./agent-dock/reactions.js").LarkReaction,
  "botId" | "chatId"
>;

export interface LarkMessageDeletedEvent {
  appId: string;
  chatId: string;
  messageId: string;
}

export interface LarkTransportClientFeatures {
  /** Upload with bot authority; the returned key belongs to this application's bot. */
  uploadImage?(config: StoredLarkChannelConfig, input: { image: Buffer }): Promise<string>;
  sendMessage?(
    config: StoredLarkChannelConfig,
    input: LarkSendMessageInput,
  ): Promise<LarkThreadReplyResult>;
  /** 上传文件到飞书 IM，返回 file_key；未实现时渠道语音总结不可用。 */
  uploadFile?(config: StoredLarkChannelConfig, input: LarkUploadFileInput): Promise<string>;
  deleteMessage?(config: StoredLarkChannelConfig, messageId: string): Promise<void>;
  patchCard?(
    config: StoredLarkChannelConfig,
    messageId: string,
    card: unknown,
    signal?: AbortSignal,
  ): Promise<void>;
  createCard?(
    config: StoredLarkChannelConfig,
    card: unknown,
    signal?: AbortSignal,
  ): Promise<string>;
  streamCardContent?(
    config: StoredLarkChannelConfig,
    cardId: string,
    text: string,
    sequence: number,
    uuid: string,
    signal?: AbortSignal,
  ): Promise<void>;
  finalizeCard?(
    config: StoredLarkChannelConfig,
    cardId: string,
    sequence: number,
    uuid: string,
    summary: string,
    signal?: AbortSignal,
  ): Promise<void>;
}

export function larkTextCard(text: string, streaming = false): Record<string, unknown> {
  return {
    schema: "2.0",
    config: {
      streaming_mode: streaming,
      summary: { content: text.slice(0, 100) },
    },
    body: { elements: [{ tag: "markdown", element_id: "answer", content: text || "..." }] },
  };
}
