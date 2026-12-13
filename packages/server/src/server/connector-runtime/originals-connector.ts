import type { InboxEvent } from "@getpaseo/protocol/personal-inbox";
import type { ConnectorAdapter } from "./connector-service.js";

export interface OriginalMessage {
  id: string;
  version: string;
  changedAt: number;
  body: string;
  sourceUrl: string;
  raw: NonNullable<InboxEvent["raw"]>;
  sender?: string;
  threadId?: string;
  deleted?: boolean;
  attachments?: InboxEvent["attachments"];
}
/** Parent channel services provide already-authorized originals, not bot-rendered summaries. */
export interface OriginalsReadPort {
  capabilities?: ConnectorAdapter["capabilities"];
  features?: Pick<
    ConnectorAdapter,
    "search" | "archive" | "history" | "threads" | "files" | "settle" | "actions"
  >;
  readOriginals(input: {
    cursor: string | null;
    limit: number;
    signal?: AbortSignal;
  }): Promise<{ originals: OriginalMessage[]; cursor: string; hasMore: boolean }>;
}
export function createOriginalsConnector(input: {
  id: string;
  kind: "lark" | "wecom";
  account: string;
  port: OriginalsReadPort;
}): ConnectorAdapter {
  return {
    id: input.id,
    kind: input.kind,
    account: input.account,
    ...input.port.features,
    capabilities: input.port.capabilities ?? ["read"],
    async readPage(request) {
      const page = await input.port.readOriginals(request);
      if (page.originals.length > request.limit)
        throw new Error("Originals page exceeded its budget");
      return {
        cursor: page.cursor,
        hasMore: page.hasMore,
        events: page.originals.map((original) => ({
          source: { kind: input.kind, account: input.account, item: original.id },
          version: original.version,
          changedAt: original.changedAt,
          sourceUrl: original.sourceUrl,
          body: original.deleted ? "Message withdrawn" : original.body,
          raw: original.raw,
          attachments: original.deleted ? [] : (original.attachments ?? []),
          provenance: {
            sender: original.sender,
            threadId: original.threadId,
            deleted: original.deleted,
          },
        })),
      };
    },
  };
}
