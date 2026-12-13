import { execFile } from "node:child_process";
import { promisify } from "node:util";
import path from "node:path";
import { z } from "zod";

const executeFile = promisify(execFile);
const APPLE_EPOCH_MS = Date.UTC(2001, 0, 1);
const MAX_SQL_INTEGER = 9_223_372_036_854_775_807n;
const MAGIC = Buffer.from("\x04\x0bstreamtyped");
const STRING_CLASS = Buffer.from("\x08NSString");
const STRING_TYPE = Buffer.from([0x84, 1, 43]);
const utf8 = new TextDecoder("utf-8", { fatal: true });

/** Adapted from Persona's MIT-licensed modules/imessage/typedstream.go; see NOTICE.md. */
export function decodeIMessageBody(bytes: Uint8Array): string {
  const blob = Buffer.from(bytes);
  if (!blob.subarray(0, MAGIC.length).equals(MAGIC))
    throw new Error("Invalid iMessage typedstream");
  let remaining = blob.subarray(MAGIC.length);
  while (remaining.length) {
    const index = remaining.indexOf(STRING_CLASS);
    if (index < 0) break;
    remaining = remaining.subarray(index + STRING_CLASS.length);
    const typeIndex = remaining.subarray(0, 16).indexOf(STRING_TYPE);
    if (typeIndex < 0) continue;
    remaining = remaining.subarray(typeIndex + STRING_TYPE.length);
    if (!remaining.length) throw new Error("Invalid typedstream length");
    const tag = remaining[0]!;
    let length: number;
    let offset: number;
    if (tag < 0x80) {
      length = tag;
      offset = 1;
    } else if (tag === 0x81 && remaining.length >= 3) {
      length = remaining.readUInt16LE(1);
      offset = 3;
    } else if (tag === 0x82 && remaining.length >= 5) {
      length = remaining.readUInt32LE(1);
      offset = 5;
    } else throw new Error("Invalid typedstream length");
    if (length > 1 << 26 || length > remaining.length - offset)
      throw new Error("Invalid typedstream length");
    return utf8.decode(remaining.subarray(offset, offset + length));
  }
  throw new Error("No NSString in iMessage typedstream");
}

const ChatSchema = z.object({ id: z.string(), name: z.string() });
const AttachmentSchema = z.object({
  id: z.string(),
  filename: z.string().nullable(),
  mimeType: z.string().nullable(),
  name: z.string().nullable(),
  bytes: z.number().nonnegative(),
});
const RowSchema = z.object({
  rowId: z.string().regex(/^\d+$/),
  id: z.string(),
  text: z.string().nullable(),
  bodyHex: z.string().nullable(),
  date: z.string().regex(/^\d+$/),
  changed: z.string().regex(/^\d+$/),
  edited: z.string().regex(/^\d+$/),
  retracted: z.string().regex(/^\d+$/),
  fromSelf: z.number(),
  sender: z.string().nullable(),
  threadId: z.string().nullable(),
  chatsJson: z.string(),
  attachmentsJson: z.string(),
});
type MessageRow = z.infer<typeof RowSchema>;

export interface IMessageItem {
  id: string;
  accountId: string;
  source: "imessage";
  version: string;
  occurredAt: string;
  changedAt: string;
  sender: string | null;
  fromSelf: boolean;
  threadId: string | null;
  body: string;
  bodyError: string | null;
  deleted: boolean;
  chats: z.infer<typeof ChatSchema>[];
  attachments: z.infer<typeof AttachmentSchema>[];
}
export interface IMessagePage {
  items: IMessageItem[];
  cursor: string | undefined;
  hasMore: boolean;
}
export interface IMessageReadOptions {
  databasePath: string;
  accountId: string;
  limit?: number;
  cursor?: string;
  sqliteBinary?: string;
  signal?: AbortSignal;
}

/** Reads in an OS subprocess so Messages database scans never occupy the daemon thread. */
async function query(options: IMessageReadOptions, sql: string): Promise<unknown[]> {
  const { stdout } = await executeFile(
    options.sqliteBinary ?? "sqlite3",
    ["-readonly", "-json", options.databasePath, `PRAGMA query_only=ON; ${sql}`],
    { timeout: 15_000, maxBuffer: 8 * 1024 * 1024, signal: options.signal },
  );
  return z.array(z.unknown()).parse(JSON.parse(stdout.trim() || "[]"));
}

function parseCursor(cursor: string | undefined): { changed: bigint; rowId: bigint } {
  if (!cursor) return { changed: 0n, rowId: 0n };
  const parts = /^(\d+):(\d+)$/.exec(cursor);
  if (!parts) throw new Error("Invalid iMessage cursor");
  const changed = BigInt(parts[1]!);
  const rowId = BigInt(parts[2]!);
  if (changed > MAX_SQL_INTEGER || rowId > MAX_SQL_INTEGER)
    throw new Error("Invalid iMessage cursor");
  return { changed, rowId };
}

function timestamp(nanoseconds: string): string {
  return new Date(APPLE_EPOCH_MS + Number(BigInt(nanoseconds) / 1_000_000n)).toISOString();
}

function itemFromRow(row: MessageRow, accountId: string): IMessageItem {
  let body = (row.text ?? "").replaceAll("\ufffc", "").trim();
  let bodyError: string | null = null;
  if (!body && row.bodyHex) {
    try {
      if (row.bodyHex.length % 2 || !/^[\da-f]+$/i.test(row.bodyHex))
        throw new Error("Invalid attributedBody encoding");
      body = decodeIMessageBody(Buffer.from(row.bodyHex, "hex")).replaceAll("\ufffc", "").trim();
    } catch (error) {
      bodyError = error instanceof Error ? error.message : "Unreadable attributedBody";
    }
  }
  const deleted = BigInt(row.retracted) > 0n;
  return {
    id: row.id,
    accountId,
    source: "imessage",
    version: `${row.date}:${row.edited}:${row.retracted}`,
    occurredAt: timestamp(row.date),
    changedAt: timestamp(row.changed),
    sender: row.sender,
    fromSelf: row.fromSelf !== 0,
    threadId: row.threadId,
    body: deleted ? "" : body,
    bodyError,
    deleted,
    chats: z.array(ChatSchema).parse(JSON.parse(row.chatsJson)),
    attachments: deleted ? [] : z.array(AttachmentSchema).parse(JSON.parse(row.attachmentsJson)),
  };
}

export async function readIMessagePage(options: IMessageReadOptions): Promise<IMessagePage> {
  if (!path.isAbsolute(options.databasePath))
    throw new Error("iMessage database path must be absolute");
  if (!options.accountId.trim()) throw new Error("iMessage account ID is required");
  const limit = options.limit ?? 50;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200)
    throw new Error("iMessage limit must be between 1 and 200");
  const cursor = parseCursor(options.cursor);
  const columns = z
    .array(z.object({ name: z.string() }))
    .parse(await query(options, "PRAGMA table_info(message)"));
  const names = new Set(columns.map((column) => column.name));
  for (const column of ["guid", "text", "date", "is_from_me", "handle_id"]) {
    if (!names.has(column)) throw new Error(`Unsupported Messages schema: missing ${column}`);
  }
  function optional(column: string, fallback: string): string {
    return names.has(column) ? `COALESCE(m.${column}, ${fallback})` : fallback;
  }
  const edited = optional("date_edited", "0");
  const retracted = optional("date_retracted", "0");
  const changed = `MAX(COALESCE(m.date,0),${edited},${retracted})`;
  const rows = z.array(RowSchema).parse(
    await query(
      options,
      `SELECT
    CAST(m.ROWID AS TEXT) rowId, m.guid id, m.text text,
    ${names.has("attributedBody") ? "hex(m.attributedBody)" : "NULL"} bodyHex,
    CAST(COALESCE(m.date,0) AS TEXT) date, CAST(${changed} AS TEXT) changed,
    CAST(${edited} AS TEXT) edited, CAST(${retracted} AS TEXT) retracted,
    m.is_from_me fromSelf, h.id sender, ${names.has("thread_originator_guid") ? "m.thread_originator_guid" : "NULL"} threadId,
    (SELECT json_group_array(json_object('id',c.guid,'name',COALESCE(c.display_name,'')))
      FROM chat_message_join j JOIN chat c ON c.ROWID=j.chat_id WHERE j.message_id=m.ROWID) chatsJson,
    (SELECT json_group_array(json_object('id',CAST(a.ROWID AS TEXT),'filename',a.filename,'mimeType',a.mime_type,
      'name',a.transfer_name,'bytes',COALESCE(a.total_bytes,0)))
      FROM message_attachment_join aj JOIN attachment a ON a.ROWID=aj.attachment_id WHERE aj.message_id=m.ROWID) attachmentsJson
    FROM message m LEFT JOIN handle h ON h.ROWID=m.handle_id
    WHERE ${optional("associated_message_type", "0")}=0 AND
      (${changed}>${cursor.changed} OR (${changed}=${cursor.changed} AND m.ROWID>${cursor.rowId}))
    ORDER BY ${changed},m.ROWID LIMIT ${limit + 1}`,
    ),
  );
  const selected = rows.slice(0, limit);
  const last = selected.at(-1);
  return {
    items: selected.map((row) => itemFromRow(row, options.accountId)),
    cursor: last ? `${last.changed}:${last.rowId}` : options.cursor,
    hasMore: rows.length > limit,
  };
}
