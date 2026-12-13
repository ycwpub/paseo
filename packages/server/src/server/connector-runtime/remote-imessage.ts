import { createHash } from "node:crypto";
import { z } from "zod";
import type { InboxEvent } from "@getpaseo/protocol/personal-inbox";
import type { ConnectorAdapter } from "./connector-service.js";
import type { AuthorizedCommandPort } from "./command-port.js";

const Message = z
  .object({
    id: z.string().min(1),
    at: z.string().datetime(),
    kind: z.string(),
    from_me: z.boolean().optional(),
    sender: z.object({ handle: z.string(), name: z.string().optional() }).optional(),
    text: z.string().optional(),
    reply_to: z.string().optional(),
    unsent: z.boolean().optional(),
    undecoded: z.boolean().optional(),
    attachments: z
      .array(
        z
          .object({
            name: z.string().optional(),
            mime: z.string().optional(),
            size: z.number().int().nonnegative().optional(),
          })
          .passthrough(),
      )
      .max(100)
      .optional(),
  })
  .passthrough();
const Chat = z
  .object({ id: z.string().regex(/^imessage-[a-f0-9]{12}$/), name: z.string() })
  .passthrough();
const Messages = z.object({
  chat: Chat,
  messages: z.array(Message).max(200),
  more: z.boolean().optional(),
  before: z.string().max(256).optional(),
});
const Chats = z.object({
  chats: z.array(Chat).max(200),
  more: z.boolean().optional(),
  before: z.string().max(256).optional(),
});
const Hits = z.object({ hits: z.array(z.object({ chat: Chat, message: Message })).max(200) });
const Changes = z.object({
  batches: z.array(z.object({ chat: Chat, messages: z.array(Message).max(200) })).max(200),
  next: z.string().regex(/^\d+$/).max(2048),
  more: z.boolean().optional(),
});
function messageEvent(
  message: z.infer<typeof Message>,
  chat: z.infer<typeof Chat>,
  account: string,
): InboxEvent {
  const raw = JSON.parse(JSON.stringify({ ...message, message, chats: [chat] }));
  return {
    source: { kind: "imessage", account, item: message.id },
    version: "pending",
    changedAt: Date.parse(message.at),
    sourceUrl: `imessage://message/${encodeURIComponent(message.id)}`,
    body: message.unsent ? "Message withdrawn" : (message.text ?? ""),
    raw,
    provenance: {
      occurredAt: Date.parse(message.at),
      sender: message.sender?.handle,
      fromSelf: message.from_me ?? false,
      threadId: chat.id,
      chats: [chat.id],
      deleted: message.unsent ?? false,
    },
    attachments: message.unsent
      ? []
      : (message.attachments ?? []).map((file, index) => ({
          id: `${message.id}:${index}`,
          name: file.name ?? "attachment",
          mediaType: file.mime ?? "application/octet-stream",
          size: file.size,
          sourceRef: `${message.id}:${index}`,
          url: `imessage://message/${encodeURIComponent(message.id)}/attachments/${index}`,
        })),
  };
}
/** Persona modules/imessage/remote.go delegates to imessagewire's connector.* methods on one selected Mac. */
export function createRemoteIMessageConnector(options: {
  id: string;
  account: string;
  port: AuthorizedCommandPort;
}): ConnectorAdapter {
  const readChanges = async (
    { cursor, limit, signal }: Parameters<ConnectorAdapter["readPage"]>[0],
    days = 30,
  ) => {
    if (!Number.isInteger(limit) || limit < 1 || limit > 200)
      throw new Error("Invalid remote iMessage page budget");
    if (cursor && !/^\d+$/.test(cursor)) throw new Error("Invalid remote iMessage cursor");
    const page = Changes.parse(
      await options.port.call(
        "connector.changes",
        { id: "imessage", cursor: cursor ?? "", limit, days, keep: "all" },
        signal,
      ),
    );
    const events = new Map<string, InboxEvent>();
    for (const batch of page.batches)
      for (const message of batch.messages) {
        if (message.undecoded && !message.unsent)
          throw new Error("Remote iMessage body could not be decoded");
        const existing = events.get(message.id);
        if (existing) {
          const raw = existing.raw as Record<string, z.infer<ReturnType<typeof z.json>>>;
          if (JSON.stringify(raw.message) !== JSON.stringify(message))
            throw new Error("Conflicting remote iMessage originals");
          if (!existing.provenance!.chats!.includes(batch.chat.id)) {
            existing.provenance!.chats!.push(batch.chat.id);
            (raw.chats as unknown[]).push(batch.chat);
          }
          continue;
        }
        if (events.size >= limit) throw new Error("Remote iMessage page exceeded message budget");
        events.set(message.id, messageEvent(message, batch.chat, options.account));
      }
    for (const event of events.values()) {
      const raw = event.raw as { chats: z.infer<typeof Chat>[] };
      // Association order is not a source version; preserve all chat metadata in stable order.
      raw.chats.sort((a, b) => a.id.localeCompare(b.id));
      event.provenance!.chats = raw.chats.map((chat) => chat.id);
      event.provenance!.threadId = raw.chats[0]!.id;
      event.version = createHash("sha256").update(JSON.stringify(raw)).digest("hex");
    }
    signal?.throwIfAborted();
    return { events: [...events.values()], cursor: page.next, hasMore: page.more ?? false };
  };
  const query =
    (method: string) =>
    async (args: Record<string, z.infer<ReturnType<typeof z.json>>>, signal?: AbortSignal) => {
      const input = z
        .object({
          chat: z
            .string()
            .regex(/^imessage-[a-f0-9]{12}$/)
            .optional(),
          query: z.string().min(1).max(1000).optional(),
          before: z.string().max(256).optional(),
          days: z.number().int().min(1).max(36500).default(365),
          limit: z.number().int().min(1).max(200).default(50),
        })
        .strict()
        .parse(args);
      if (method === "connector.older" && !input.chat)
        throw new Error("Remote iMessage chat required");
      if (method === "connector.search" && !input.query)
        throw new Error("Remote iMessage query required");
      const result = await options.port.call(
        method,
        { ...input, id: "imessage", keep: "all" },
        signal,
      );
      return JSON.parse(
        JSON.stringify((method === "connector.search" ? Hits : Messages).parse(result)),
      );
    };
  return {
    id: options.id,
    kind: "imessage",
    account: options.account,
    capabilities: ["read", "search", "threads", "archive", "history"],
    readPage: (input) => readChanges(input),
    search: query("connector.search"),
    history: query("connector.older"),
    threads: async (args, signal) => {
      if (args.chat !== undefined) return query("connector.older")(args, signal);
      const input = z
        .object({
          before: z.string().max(256).optional(),
          limit: z.number().int().min(1).max(200).default(50),
        })
        .strict()
        .parse(args);
      return JSON.parse(
        JSON.stringify(
          Chats.parse(
            await options.port.call(
              "connector.chats",
              { ...input, id: "imessage", keep: "all" },
              signal,
            ),
          ),
        ),
      );
    },
    archive: async (args, signal) => {
      const input = z
        .object({
          cursor: z.string().nullable().default(null),
          limit: z.number().int().min(1).max(200).default(50),
          days: z.number().int().min(1).max(36500).default(36500),
        })
        .strict()
        .parse(args);
      return JSON.parse(JSON.stringify(await readChanges({ ...input, signal }, input.days)));
    },
  };
}
