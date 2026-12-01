import type * as lark from "@larksuiteoapi/node-sdk";
import { larkApiResultError, withLarkRateLimitRetry } from "./lark-api-request.js";
import { safeLarkTransportError } from "./lark-sdk-logger.js";
import type {
  LarkSendMessageInput,
  LarkCardAction,
  LarkCardActionResult,
  LarkMessageDeletedEvent,
} from "./lark-transport-types.js";
import type { LarkThreadReplyResult } from "./lark-client-adapter.js";

interface ApiResult {
  code?: number;
  msg?: string;
  data?: { message_id?: string; thread_id?: string; card_id?: string };
}
export class LarkSdkTransport {
  constructor(private readonly client: lark.Client) {}
  private async request(
    method: string,
    url: string,
    data?: unknown,
    params?: unknown,
  ): Promise<ApiResult> {
    return withLarkRateLimitRetry(async () => {
      const result = await this.client.request<ApiResult>({
        method,
        url,
        ...(data ? { data } : {}),
        ...(params ? { params } : {}),
      });
      const error = larkApiResultError(result);
      if (error) throw error;
      return result;
    }).catch((error) => {
      throw safeLarkTransportError(error);
    });
  }
  async send(input: LarkSendMessageInput): Promise<LarkThreadReplyResult> {
    const result = await this.request(
      "POST",
      input.replyMessageId
        ? `/open-apis/im/v1/messages/${encodeURIComponent(input.replyMessageId)}/reply`
        : "/open-apis/im/v1/messages",
      {
        msg_type: input.msgType,
        content: input.content,
        uuid: input.uuid,
        ...(input.replyMessageId ? { reply_in_thread: true } : { receive_id: input.chatId }),
      },
      input.replyMessageId ? undefined : { receive_id_type: "chat_id" },
    );
    if (!result.data?.message_id) throw new Error("Lark message response is missing message_id");
    return { messageId: result.data.message_id, threadId: result.data.thread_id ?? null };
  }
  async delete(messageId: string): Promise<void> {
    await this.request("DELETE", `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`);
  }
  async patch(messageId: string, card: unknown): Promise<void> {
    await this.request("PATCH", `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
      content: JSON.stringify(card),
    });
  }
  async create(card: unknown): Promise<string> {
    const result = await this.request("POST", "/open-apis/cardkit/v1/cards", {
      type: "card_json",
      data: JSON.stringify(card),
    });
    if (!result.data?.card_id) throw new Error("Lark CardKit response is missing card_id");
    return result.data.card_id;
  }
  async content(cardId: string, text: string, sequence: number, uuid: string): Promise<void> {
    await this.request(
      "PUT",
      `/open-apis/cardkit/v1/cards/${encodeURIComponent(cardId)}/elements/answer/content`,
      {
        content: text,
        sequence,
        uuid,
      },
    );
  }
  async finalize(cardId: string, sequence: number, uuid: string, summary: string): Promise<void> {
    await this.request(
      "PATCH",
      `/open-apis/cardkit/v1/cards/${encodeURIComponent(cardId)}/settings`,
      {
        sequence,
        uuid,
        settings: JSON.stringify({
          config: { streaming_mode: false, summary: { content: summary } },
        }),
      },
    );
  }
}
function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
export function normalizeLarkCardAction(raw: unknown, appId: string): LarkCardAction | null {
  const root = record(raw);
  const header = record(root.header);
  if (header.app_id !== undefined && header.app_id !== appId) return null;
  const event = root.event ? record(root.event) : root;
  if (root.app_id !== undefined && root.app_id !== appId) return null;
  if (event.app_id !== undefined && event.app_id !== appId) return null;
  const operator = record(event.operator);
  const context = record(event.context);
  const action = record(event.action);
  const userOpenId = operator.open_id;
  const chatId = context.open_chat_id;
  const messageId = context.open_message_id;
  if (
    typeof userOpenId !== "string" ||
    !userOpenId ||
    typeof chatId !== "string" ||
    !chatId ||
    typeof messageId !== "string" ||
    !messageId
  )
    return null;
  return {
    appId,
    userOpenId,
    chatId,
    messageId,
    value: record(action.value),
    formValue: record(action.form_value),
  };
}
export function normalizeLarkMessageDeleted(
  raw: unknown,
  appId: string,
): LarkMessageDeletedEvent | null {
  const root = record(raw);
  const header = record(root.header);
  const event = root.event ? record(root.event) : root;
  for (const source of [root, header, event]) {
    if (source.app_id !== undefined && source.app_id !== appId) return null;
  }
  if (
    typeof event.message_id !== "string" ||
    !event.message_id ||
    typeof event.chat_id !== "string" ||
    !event.chat_id
  )
    return null;
  return { appId, messageId: event.message_id, chatId: event.chat_id };
}
export const LARK_CARD_UNAVAILABLE: LarkCardActionResult = {
  toast: { type: "error", content: "This request is unavailable; open Paseo" },
};
