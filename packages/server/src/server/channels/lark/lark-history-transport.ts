import * as lark from "@larksuiteoapi/node-sdk";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkHistoryTransport } from "./lark-invocation-history.js";
import { createLarkSdkLogger } from "./lark-sdk-logger.js";

interface MessageListResult {
  code?: number;
  data?: { items?: unknown[]; has_more?: boolean; page_token?: string };
}

export function createLarkHistoryTransport(config: StoredLarkChannelConfig): LarkHistoryTransport {
  if (!config.appId || !config.appSecret) throw new Error("Lark bot credentials unavailable");
  const client = new lark.Client({
    appId: config.appId,
    appSecret: config.appSecret,
    appType: lark.AppType.SelfBuild,
    domain: config.domain === "lark" ? lark.Domain.Lark : lark.Domain.Feishu,
    // SDK diagnostics may contain authorization headers and message content.
    logger: createLarkSdkLogger(),
  });
  async function get(
    url: string,
    params: Record<string, string | number>,
  ): Promise<MessageListResult> {
    const result = await client.request<MessageListResult>({
      method: "GET",
      url,
      params,
      timeout: 15_000,
      maxContentLength: 1024 * 1024,
    });
    if (result.code !== 0) throw new Error("Lark history API read failed");
    return result;
  }
  return {
    async list(input) {
      const result = await get("/open-apis/im/v1/messages", {
        container_id_type: input.threadId ? "thread" : "chat",
        container_id: input.threadId ?? input.chatId,
        page_size: Math.min(input.limit, 50),
        sort_type: "ByCreateTimeDesc",
        with_sender_name: "true",
        ...(input.beforeTime !== null ? { end_time: Math.ceil(input.beforeTime / 1000) } : {}),
        ...(input.token ? { page_token: input.token } : {}),
      });
      return {
        items: result.data?.items ?? [],
        nextToken: result.data?.has_more ? (result.data.page_token ?? null) : null,
      };
    },
    async get(messageId, userCardContent) {
      const result = await get(
        `/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`,
        userCardContent ? { card_msg_content_type: "user_card_content" } : {},
      );
      return result.data?.items?.[0] ?? null;
    },
    async resource(messageId, key, type) {
      const result = await client.im.v1.messageResource.get({
        path: { message_id: messageId, file_key: key },
        params: { type },
      });
      return result.getReadableStream();
    },
  };
}
