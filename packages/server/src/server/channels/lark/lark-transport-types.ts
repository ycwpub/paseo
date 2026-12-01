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
}

export interface LarkMessagePayload {
  msgType: "text" | "interactive";
  content: string;
  replyMessageId?: string;
}

export interface LarkSendMessageInput extends LarkMessagePayload {
  chatId: string;
  uuid: string;
}

export interface LarkCardAction {
  appId: string;
  chatId: string;
  userOpenId: string;
  messageId: string;
  value: Record<string, unknown>;
  formValue: Record<string, unknown>;
}

export interface LarkCardActionResult {
  toast: { type: "success" | "error" | "info"; content: string };
}

export interface LarkCardEventHandlers {
  onCardAction(action: LarkCardAction): Promise<LarkCardActionResult>;
  onMessageDeleted?(event: LarkMessageDeletedEvent): Promise<void>;
}

export interface LarkMessageDeletedEvent {
  appId: string;
  chatId: string;
  messageId: string;
}

export interface LarkTransportClientFeatures {
  sendMessage?(
    config: StoredLarkChannelConfig,
    input: LarkSendMessageInput,
  ): Promise<LarkThreadReplyResult>;
  deleteMessage?(config: StoredLarkChannelConfig, messageId: string): Promise<void>;
  patchCard?(config: StoredLarkChannelConfig, messageId: string, card: unknown): Promise<void>;
  createCard?(config: StoredLarkChannelConfig, card: unknown): Promise<string>;
  streamCardContent?(
    config: StoredLarkChannelConfig,
    cardId: string,
    text: string,
    sequence: number,
    uuid: string,
  ): Promise<void>;
  finalizeCard?(
    config: StoredLarkChannelConfig,
    cardId: string,
    sequence: number,
    uuid: string,
    summary: string,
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
