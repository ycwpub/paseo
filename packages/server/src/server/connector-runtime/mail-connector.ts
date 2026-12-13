import { createHash } from "node:crypto";
import { ImapFlow, type ImapFlowOptions } from "imapflow";
import { simpleParser } from "mailparser";
import { z } from "zod";
import type { InboxEvent } from "@getpaseo/protocol/personal-inbox";
import type { ManagedConnector } from "./configured-sources.js";
import type { MailArtifacts } from "./mail-artifacts.js";

const MailCursor = z.object({
  next: z.number().int().nonnegative(),
  boxes: z.record(
    z.string(),
    z.object({ validity: z.string(), uid: z.number().int().nonnegative() }),
  ),
});
export interface MailConnectorOptions {
  id: string;
  account: string;
  mailboxes: string[];
  imap: ImapFlowOptions;
  createClient?: (options: ImapFlowOptions) => ImapFlow;
  artifacts?: MailArtifacts;
}
async function readMailMessage(
  connection: ImapFlow,
  account: string,
  mailbox: string,
  validity: string,
  uid: number,
  artifacts?: MailArtifacts,
): Promise<InboxEvent> {
  const message = await connection.fetchOne(
    String(uid),
    { uid: true, source: true, internalDate: true },
    { uid: true },
  );
  if (!message || !message.source)
    throw new Error("Mail original disappeared during read; retry source page");
  if (message.source.length > 8_000_000) throw new Error("Mail MIME exceeds 8MB budget");
  const parsed = await simpleParser(message.source, {
    skipHtmlToText: false,
    skipTextToHtml: true,
    maxHtmlLengthToParse: 80000,
  });
  const item = `${encodeURIComponent(mailbox)}:${validity}:${message.uid}`;
  const changedAt =
    parsed.date?.getTime() ?? (message.internalDate ? new Date(message.internalDate).getTime() : 0);
  if (!Number.isFinite(changedAt) || changedAt < 0) throw new Error("Invalid mail date");
  const sourceUrl = `mail://message/${encodeURIComponent(account)}/${item}`;
  return {
    source: { kind: "mail", account, item },
    version: createHash("sha256").update(message.source).digest("hex"),
    changedAt,
    sourceUrl,
    body: `${parsed.subject ?? ""}\n${parsed.text ?? ""}`,
    raw: {
      mailbox,
      uid: message.uid,
      uidValidity: validity,
      messageId: parsed.messageId ?? "",
      from: parsed.from?.text ?? "",
      to: Array.isArray(parsed.to)
        ? parsed.to.map((address) => address.text).join(", ")
        : (parsed.to?.text ?? ""),
    },
    provenance: { sender: parsed.from?.text, threadId: parsed.inReplyTo ?? parsed.messageId },
    attachments: parsed.attachments.map((attachment, index) => {
      if (!artifacts) throw new Error("Durable mail attachment store is not installed");
      const stored = artifacts.put(
        `${item}:${index}`,
        attachment.filename ?? "attachment",
        attachment.contentType,
        attachment.content,
      );
      return {
        id: `${item}:${index}`,
        name: attachment.filename ?? "attachment",
        mediaType: attachment.contentType,
        size: attachment.size,
        digest: stored.digest,
        url: `${sourceUrl}/attachments/${index}`,
        sourceRef: stored.ref,
      };
    }),
  };
}
async function readMailRange(
  connection: ImapFlow,
  account: string,
  mailbox: string,
  validity: string,
  uid: number,
  end: number,
  artifacts?: MailArtifacts,
): Promise<InboxEvent[]> {
  if (end <= uid) return [];
  // Complete the size-preflight iterator before issuing body commands (ImapFlow's lock contract).
  const entries: number[] = [];
  for await (const metadata of connection.fetch(
    `${uid + 1}:${end}`,
    { uid: true, size: true },
    { uid: true },
  )) {
    if (metadata.uid <= uid || metadata.uid > end) continue;
    if (metadata.size === undefined || metadata.size > 8_000_000)
      throw new Error("Mail MIME size missing or exceeds 8MB budget");
    entries.push(metadata.uid);
  }
  const events: InboxEvent[] = [];
  for (const entry of entries)
    events.push(await readMailMessage(connection, account, mailbox, validity, entry, artifacts));
  return events;
}
export function createMailConnector(options: MailConnectorOptions): ManagedConnector {
  const boxes = z.array(z.string().min(1).max(128)).min(1).max(8).parse(options.mailboxes);
  if (new Set(boxes).size !== boxes.length) throw new Error("Duplicate mailboxes");
  const clients = new Set<ImapFlow>();
  function client(signal?: AbortSignal) {
    signal?.throwIfAborted();
    const connection = (options.createClient ?? ((settings) => new ImapFlow(settings)))({
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 60000,
      ...options.imap,
      disableAutoIdle: true,
      maxIdleTime: 30000,
    });
    connection.on("error", () => {});
    clients.add(connection);
    const abort = () => connection.close();
    signal?.addEventListener("abort", abort, { once: true });
    return {
      connection,
      close() {
        signal?.removeEventListener("abort", abort);
        clients.delete(connection);
        connection.close();
      },
    };
  }
  return {
    id: options.id,
    kind: "mail",
    account: options.account,
    capabilities: ["read", "search", ...(options.artifacts ? ["files" as const] : [])],
    async files(args) {
      if (!options.artifacts) throw new Error("Durable mail attachment store is not installed");
      return options.artifacts.read(z.object({ ref: z.string() }).parse(args).ref);
    },
    async search(args, signal) {
      const input = z
        .discriminatedUnion("operation", [
          z.object({ operation: z.literal("folders") }),
          z.object({
            operation: z.literal("messages"),
            mailbox: z.string().min(1).max(128),
            query: z.string().min(1).max(1000),
            limit: z.number().int().min(1).max(200).default(50),
            beforeUid: z.number().int().min(1).optional(),
          }),
        ])
        .parse(args);
      const session = client(signal);
      try {
        await session.connection.connect();
        if (input.operation === "folders") {
          const folders = await session.connection.list();
          if (folders.length > 200) throw new Error("Mail folder discovery exceeds budget");
          return {
            folders: folders.map((box) => ({
              path: box.path,
              name: box.name,
              delimiter: box.delimiter,
              specialUse: box.specialUse ?? null,
            })),
          };
        }
        if (!boxes.includes(input.mailbox))
          throw new Error("Mail search mailbox is not configured");
        const selected = await session.connection.mailboxOpen(input.mailbox, { readOnly: true });
        if (input.beforeUid === 1)
          return {
            events: [],
            hasMore: false,
            beforeUid: null,
            uidValidity: String(selected.uidValidity),
          };
        const ids = await session.connection.search(
          { text: input.query, ...(input.beforeUid ? { uid: `1:${input.beforeUid - 1}` } : {}) },
          { uid: true },
        );
        if (!ids) throw new Error("Mail search failed");
        const matches = ids
          .filter((uid) => !input.beforeUid || uid < input.beforeUid)
          .sort((a, b) => a - b);
        const page = matches.slice(-input.limit),
          events: InboxEvent[] = [];
        for (const uid of page)
          events.push(
            ...(await readMailRange(
              session.connection,
              options.account,
              input.mailbox,
              String(selected.uidValidity),
              uid - 1,
              uid,
              options.artifacts,
            )),
          );
        signal?.throwIfAborted();
        return JSON.parse(
          JSON.stringify({
            events,
            hasMore: matches.length > page.length,
            beforeUid: page[0] ?? null,
            uidValidity: String(selected.uidValidity),
          }),
        );
      } finally {
        session.close();
      }
    },
    async readPage({ cursor, limit, signal }) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 200)
        throw new Error("Invalid mail page budget");
      const state = cursor
        ? MailCursor.parse(JSON.parse(cursor))
        : { next: 0, boxes: {} as Record<string, { validity: string; uid: number }> };
      if (state.next >= boxes.length) throw new Error("Mail cursor mailbox mismatch");
      const events = [],
        session = client(signal);
      try {
        await session.connection.connect();
        for (let index = state.next; index < boxes.length; index++) {
          signal?.throwIfAborted();
          const mailbox = boxes[index]!,
            selected = await session.connection.mailboxOpen(mailbox, { readOnly: true });
          const validity = String(selected.uidValidity),
            previous = state.boxes[mailbox];
          const uid = previous?.validity === validity ? previous.uid : 0;
          const high = Math.max(uid, selected.uidNext - 1),
            end = Math.min(high, uid + (limit - events.length));
          events.push(
            ...(await readMailRange(
              session.connection,
              options.account,
              mailbox,
              validity,
              uid,
              end,
              options.artifacts,
            )),
          );
          state.boxes[mailbox] = { validity, uid: end };
          const hasMore = end < high || (events.length >= limit && index < boxes.length - 1);
          if (hasMore) {
            state.next = end < high ? index : index + 1;
            return { events, cursor: JSON.stringify(state), hasMore: true };
          }
        }
        state.next = 0;
        return { events, cursor: JSON.stringify(state), hasMore: false };
      } finally {
        session.close();
      }
    },
    async watch(onChange, signal) {
      const controller = new AbortController(),
        combined = AbortSignal.any([signal, controller.signal]);
      try {
        await Promise.all(
          boxes.map(async (mailbox) => {
            const session = client(combined);
            let changed = false;
            session.connection.on("exists", () => {
              changed = true;
              void session.connection.noop().catch(() => {});
            });
            session.connection.on("expunge", () => {
              changed = true;
              void session.connection.noop().catch(() => {});
            });
            try {
              await session.connection.connect();
              if (!session.connection.capabilities.has("IDLE"))
                throw new Error("IMAP server does not support IDLE");
              await session.connection.mailboxOpen(mailbox, { readOnly: true });
              changed = false;
              while (!combined.aborted) {
                await session.connection.idle();
                if (changed) {
                  changed = false;
                  await onChange();
                }
              }
            } catch (error) {
              if (!combined.aborted) {
                controller.abort(error);
                throw error;
              }
            } finally {
              session.close();
            }
          }),
        );
      } finally {
        controller.abort();
      }
    },
    close() {
      for (const connection of clients) connection.close();
      clients.clear();
    },
  };
}
