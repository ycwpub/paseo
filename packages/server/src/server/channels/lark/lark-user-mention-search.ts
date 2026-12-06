import type { LarkUserMessageSearchOptions } from "./lark-client-adapter.js";
import { larkApiResultError, withLarkRateLimitRetry } from "./lark-api-request.js";

export interface LarkUserMentionRequest {
  method: "POST" | "GET";
  url: string;
  params: Record<string, string | number | boolean>;
  data?: unknown;
}
interface SearchResult {
  code?: number;
  msg?: string;
  data?: { items?: unknown[]; has_more?: boolean; page_token?: string };
}
function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function searchMessageId(item: unknown): string {
  const entry = record(item);
  const meta = record(entry?.meta_data);
  const id = typeof item === "string" ? item : (entry?.id ?? meta?.message_id);
  if (typeof id !== "string" || !id.trim()) {
    throw new Error("Lark mention search result is missing message ID");
  }
  return id.trim();
}

/** The caller binds every request to the same application's user OAuth token. */
export async function searchLarkUserMentions(
  request: (input: LarkUserMentionRequest) => Promise<SearchResult>,
  window: LarkUserMessageSearchOptions,
  openId: string,
): Promise<unknown[]> {
  if (!openId.trim()) throw new Error("Authorized Lark user ID is missing");
  const call = async (input: LarkUserMentionRequest) =>
    withLarkRateLimitRetry(async () => {
      const result = await request(input);
      const error = larkApiResultError(result);
      if (error) throw error;
      if (!result.data || !Array.isArray(result.data.items)) {
        throw new Error("Lark user mention response is missing items");
      }
      return { ...result.data, items: result.data.items };
    });
  const ids = new Set<string>();
  const visited = new Set<string>();
  let pageToken: string | undefined;
  do {
    const data = await call({
      method: "POST",
      url: "/open-apis/im/v1/messages/search",
      params: { page_size: 50, ...(pageToken ? { page_token: pageToken } : {}) },
      data: {
        query: "",
        filter: {
          chat_type: "group",
          // is_at_me returned bot mentions in real same-app validation.
          at_chatter_ids: [openId],
          time_range: {
            // Message search rejects fractional seconds (99992402).
            start_time: new Date(window.startTime * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
            end_time: new Date(window.endTime * 1000).toISOString().replace(/\.\d{3}Z$/, "Z"),
          },
        },
      },
    });
    for (const item of data.items) ids.add(searchMessageId(item));
    pageToken = data.has_more ? data.page_token?.trim() : undefined;
    if (data.has_more && (!pageToken || visited.has(pageToken))) {
      throw new Error("Lark mention search returned an invalid or repeated page token");
    }
    if (pageToken) visited.add(pageToken);
  } while (pageToken);
  // Sequential detail reads bound request pressure; one failure preserves the whole window.
  const messages: unknown[] = [];
  for (const id of ids) {
    const data = await call({
      method: "GET",
      url: `/open-apis/im/v1/messages/${encodeURIComponent(id)}`,
      params: { user_id_type: "open_id", with_sender_name: true },
    });
    if (!data.items?.length) throw new Error(`Lark mention message unavailable: ${id}`);
    messages.push(...data.items);
  }
  return messages;
}
