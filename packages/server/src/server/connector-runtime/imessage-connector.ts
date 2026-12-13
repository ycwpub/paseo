import { pathToFileURL } from "node:url";
import {
  readIMessagePage,
  type IMessageReadOptions,
  type IMessagePage,
} from "./imessage-reader.js";
import type { ConnectorAdapter } from "./connector-service.js";

export function createIMessageConnector(
  options: Omit<IMessageReadOptions, "cursor" | "limit"> & {
    id: string;
    readPage?: (input: {
      cursor?: string;
      limit: number;
      signal?: AbortSignal;
    }) => Promise<IMessagePage>;
    remote?: boolean;
  },
): ConnectorAdapter {
  return {
    id: options.id,
    kind: "imessage",
    account: options.accountId,
    capabilities: ["read"],
    async readPage({ cursor, limit, signal }) {
      signal?.throwIfAborted();
      const page = await (options.readPage
        ? options.readPage({ cursor: cursor ?? undefined, limit, signal })
        : readIMessagePage({ ...options, cursor: cursor ?? undefined, limit, signal }));
      signal?.throwIfAborted();
      return {
        cursor: page.cursor ?? "0:0",
        hasMore: page.hasMore,
        events: page.items.map((item) => {
          // Keep a failed body retryable rather than moving the cursor past missing content.
          if (item.bodyError) throw new Error(`iMessage ${item.id}: ${item.bodyError}`);
          return {
            source: { kind: "imessage", account: item.accountId, item: item.id },
            version: item.version,
            changedAt: Date.parse(item.changedAt),
            sourceUrl: `imessage://message/${encodeURIComponent(item.id)}`,
            body: item.deleted ? "消息已撤回" : item.body,
            raw: JSON.parse(JSON.stringify(item)),
            provenance: {
              occurredAt: Date.parse(item.occurredAt),
              sender: item.sender ?? undefined,
              fromSelf: item.fromSelf,
              threadId: item.threadId ?? undefined,
              deleted: item.deleted,
              chats: item.chats.map((chat) => chat.id),
            },
            attachments: (item.deleted ? [] : item.attachments).map((attachment) => ({
              id: attachment.id,
              name: attachment.name ?? "附件",
              mediaType: attachment.mimeType ?? "application/octet-stream",
              size: attachment.bytes,
              sourceRef: attachment.id,
              url:
                options.remote || !attachment.filename
                  ? `imessage://message/${encodeURIComponent(item.id)}/attachments/${encodeURIComponent(attachment.id)}`
                  : pathToFileURL(attachment.filename).href,
            })),
          };
        }),
      };
    },
  };
}
