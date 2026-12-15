import type { Readable } from "node:stream";
import { z } from "zod";
import { deriveLarkHistoryScope, type LarkInvocationContext } from "./lark-invocation-context.js";
import { normalizeLarkApiMessage } from "./lark-message-format.js";
import { isLarkProtocolAuthorizationFailure } from "./user-session/protocol/authorization-error.js";

const MAX_MESSAGE_BYTES = 256 * 1024;
const MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const LimitSchema = z.number().int().min(1).max(100);
export const LarkHistorySelectionSchema = z.object({
  scope: z.enum(["topic", "group"]),
  threadId: z.string().min(1).max(256).optional(),
  startTime: z.number().int().nonnegative().optional(),
  endTime: z.number().int().nonnegative().optional(),
});
export type LarkHistorySelection = z.infer<typeof LarkHistorySelectionSchema>;
const CursorSchema = z.object({
  invocationId: z.string().uuid(),
  token: z.string().max(4096),
  selection: z.string().optional(),
  endTime: z.number().nullable().optional(),
});

export class LarkHistoryAuthorizationError extends Error {
  constructor(
    readonly code:
      | "history_user_authorization_required"
      | "history_user_identity_changed"
      | "history_user_access_denied"
      | "history_user_authorization_unavailable",
  ) {
    super(code);
    this.name = "LarkHistoryAuthorizationError";
  }
}

/** Native gateways may reject an account before the local session state is updated. */
export function isLarkHistoryAuthorizationFailure(error: unknown): boolean {
  if (error instanceof LarkHistoryAuthorizationError) return true;
  return isLarkProtocolAuthorizationFailure(error);
}

export interface LarkHistoryTransport {
  list(input: {
    chatId: string;
    threadId: string | null;
    beforeTime: number | null;
    startTime?: number;
    /** Explicit retrieval selection; absence retains the initial prompt's source window. */
    scope?: "topic" | "group";
    limit: number;
    token?: string;
  }): Promise<{ items: unknown[]; nextToken: string | null }>;
  get(messageId: string, userCardContent: boolean): Promise<unknown | null>;
  resource(messageId: string, key: string, type: "file" | "image"): Promise<Readable>;
}

export interface LarkHistoryAttachment {
  key: string;
  type: "file" | "image";
  name: string | null;
}

export interface LarkHistoryMessage {
  messageId: string;
  chatId?: string;
  threadId?: string | null;
  rootMessageId?: string | null;
  representations: unknown[];
  attachments: LarkHistoryAttachment[];
  warnings: string[];
}

export interface LarkHistoryIndex {
  messages: {
    messageId: string;
    threadId?: string | null;
    rootMessageId?: string | null;
    senderType: string | null;
    speaker: string;
    createdAt: number | null;
    text: string;
    messageType: string | null;
    attachments: LarkHistoryAttachment[];
  }[];
  nextCursor: string | null;
  warnings: string[];
  selection?: LarkHistorySelection;
  status?: "complete" | "partial";
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function field(value: unknown, key: string): string | null {
  const found = record(value)?.[key];
  return typeof found === "string" ? found : null;
}

function attachments(message: unknown): LarkHistoryAttachment[] {
  const body = record(record(message)?.body);
  const content = body?.content ?? record(message)?.content;
  let parsed: unknown = content;
  if (typeof content === "string") {
    try {
      parsed = JSON.parse(content);
    } catch {
      return [];
    }
  }
  const result = new Map<string, LarkHistoryAttachment>();
  function visit(value: unknown, depth: number): void {
    if (depth > 20) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    const object = record(value);
    if (!object) return;
    for (const type of ["file", "image"] as const) {
      const key = field(object, `${type}_key`);
      if (key && key.length <= 512)
        result.set(key, {
          key,
          type,
          name: field(object, "file_name") ?? field(object, "name"),
        });
    }
    for (const child of Object.values(object)) visit(child, depth + 1);
  }
  visit(parsed, 0);
  return [...result.values()];
}

export class LarkInvocationHistoryReader {
  private readonly context: LarkInvocationContext;
  private readonly selection?: LarkHistorySelection;
  private endTime: number | null;

  constructor(
    context: LarkInvocationContext,
    private readonly transport: LarkHistoryTransport,
    selection?: LarkHistorySelection,
    initialSourceWindow = false,
  ) {
    this.context = context.historyAnchor
      ? Object.freeze({ ...context, ...context.historyAnchor })
      : context;
    this.selection = selection ? LarkHistorySelectionSchema.parse(selection) : undefined;
    if (this.selection?.scope === "group" && this.selection.threadId)
      throw new Error("Lark group history cannot select a thread");
    const defaultEndTime = initialSourceWindow
      ? (this.context.beforeTime ?? Date.now())
      : Date.now();
    this.endTime = this.selection
      ? (this.selection.endTime ?? defaultEndTime)
      : this.context.beforeTime;
    if (
      this.selection?.startTime !== undefined &&
      this.endTime !== null &&
      this.selection.startTime > this.endTime
    )
      throw new Error("Lark history start time exceeds end time");
  }

  async index(input: { limit?: number; cursor?: string } = {}): Promise<LarkHistoryIndex> {
    this.requireResolvedScope();
    const limit = LimitSchema.parse(input.limit ?? 30);
    const token = input.cursor ? this.restoreCursor(input.cursor) : undefined;
    let page: Awaited<ReturnType<LarkHistoryTransport["list"]>>;
    try {
      page = await this.transport.list({
        chatId: this.context.chatId,
        threadId: this.queryThread(),
        beforeTime: this.endTime,
        ...(this.selection
          ? { scope: this.selection.scope, startTime: this.selection.startTime }
          : {}),
        limit,
        token,
      });
    } catch (error) {
      if (error instanceof LarkHistoryAuthorizationError) throw error;
      if (isLarkHistoryAuthorizationFailure(error))
        throw new LarkHistoryAuthorizationError("history_user_access_denied");
      // oxlint-disable-next-line preserve-caught-error -- Raw transport causes may contain tokens.
      throw new Error("thread_history_unavailable");
    }
    const messages: LarkHistoryIndex["messages"] = [];
    const seen = new Set<string>();
    let skipped = false;
    for (const raw of page.items.slice(0, limit)) {
      if (Buffer.byteLength(JSON.stringify(raw)) > MAX_MESSAGE_BYTES) {
        skipped = true;
        continue;
      }
      if (!this.inScope(raw, false)) {
        skipped = true;
        continue;
      }
      const normalized = normalizeLarkApiMessage(raw, this.context.chatId);
      if (!normalized || seen.has(normalized.messageId)) continue;
      seen.add(normalized.messageId);
      messages.push({
        messageId: normalized.messageId,
        threadId: field(raw, "thread_id"),
        rootMessageId: field(raw, "root_id"),
        senderType: normalized.senderType ?? null,
        speaker: normalized.displayName,
        createdAt: normalized.createTime,
        text: normalized.text.slice(0, 360),
        messageType: normalized.messageType ?? null,
        attachments: attachments(raw),
      });
    }
    return {
      messages,
      nextCursor: page.nextToken
        ? Buffer.from(
            JSON.stringify({
              invocationId: this.context.invocationId,
              token: page.nextToken,
              selection: this.selectionKey(),
              endTime: this.endTime,
            }),
          ).toString("base64url")
        : null,
      warnings: skipped ? ["messages_outside_scope_or_size_limit_omitted"] : [],
      ...(this.selection
        ? {
            selection: { ...this.selection, endTime: this.endTime! },
            status: page.nextToken || skipped ? ("partial" as const) : ("complete" as const),
          }
        : {}),
    };
  }

  async quote(): Promise<LarkHistoryMessage> {
    if (!this.context.quotedMessageId)
      throw new Error("Current Lark invocation has no quoted message");
    return this.message(this.context.quotedMessageId);
  }

  async message(messageId: string): Promise<LarkHistoryMessage> {
    this.requireResolvedScope();
    z.string().min(1).max(256).parse(messageId);
    const reads = await Promise.allSettled([
      this.transport.get(messageId, false),
      this.transport.get(messageId, true),
    ]);
    for (const read of reads) {
      if (read.status === "rejected" && read.reason instanceof LarkHistoryAuthorizationError) {
        throw read.reason;
      }
    }
    const representations = reads.flatMap((read) =>
      read.status === "fulfilled" && read.value ? [read.value] : [],
    );
    if (!representations.length) throw new Error("message_unavailable");
    for (const raw of representations) {
      if (field(raw, "message_id") !== messageId || !this.inScope(raw, true)) {
        throw new Error("Lark message is outside the current invocation's chat/topic");
      }
    }
    if (Buffer.byteLength(JSON.stringify(representations)) > MAX_MESSAGE_BYTES) {
      throw new Error("Lark full message exceeds the 256 KiB size limit");
    }
    const allAttachments = new Map<string, LarkHistoryAttachment>();
    for (const raw of representations) {
      for (const item of attachments(raw)) allAttachments.set(item.key, item);
    }
    return {
      messageId,
      chatId: this.context.chatId,
      threadId: field(representations[0], "thread_id"),
      rootMessageId: field(representations[0], "root_id"),
      representations,
      attachments: [...allAttachments.values()],
      warnings: representations.length < 2 ? ["message_representation_unavailable"] : [],
    };
  }

  async attachment(
    messageId: string,
    key: string,
  ): Promise<{
    attachment: LarkHistoryAttachment;
    bytes: Buffer;
  }> {
    const message = await this.message(messageId);
    const attachment = message.attachments.find((candidate) => candidate.key === key);
    if (!attachment) throw new Error("Attachment key is not in the scoped Lark message");
    let stream: Readable;
    try {
      stream = await this.transport.resource(messageId, key, attachment.type);
    } catch (error) {
      if (error instanceof LarkHistoryAuthorizationError) throw error;
      // oxlint-disable-next-line preserve-caught-error -- Raw transport causes may contain tokens.
      throw new Error("attachment_unavailable");
    }
    const timer = setTimeout(() => stream.destroy(new Error("Attachment read timed out")), 15_000);
    timer.unref();
    const chunks: Buffer[] = [];
    let size = 0;
    try {
      for await (const chunk of stream) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
        size += bytes.byteLength;
        if (size > MAX_ATTACHMENT_BYTES) {
          throw new Error("Lark attachment exceeds the 20 MiB size limit");
        }
        chunks.push(bytes);
      }
      return { attachment, bytes: Buffer.concat(chunks) };
    } catch {
      throw new Error(
        size > MAX_ATTACHMENT_BYTES
          ? "Lark attachment exceeds the 20 MiB size limit"
          : "attachment_read_failed",
      );
    } finally {
      clearTimeout(timer);
      stream.destroy();
    }
  }

  private inScope(raw: unknown, allowQuote: boolean): boolean {
    if (field(raw, "chat_id") !== this.context.chatId) return false;
    const id = field(raw, "message_id");
    if (!this.inTimeRange(raw)) return false;
    if (this.selection?.scope === "group") return true;
    if (this.selection?.threadId)
      return (
        field(raw, "thread_id") === this.selection.threadId ||
        field(raw, "root_id") === this.selection.threadId ||
        id === this.selection.threadId
      );
    if (
      id === this.context.rootMessageId ||
      id === this.context.messageId ||
      (allowQuote && id === this.context.quotedMessageId)
    )
      return true;
    if (this.context.historyScope === "chat") return true;
    const threadId = field(raw, "thread_id");
    const rootId = field(raw, "root_id");
    return (
      (this.context.threadId !== null && threadId === this.context.threadId) ||
      (rootId !== null && rootId === this.context.rootMessageId)
    );
  }

  private inTimeRange(raw: unknown): boolean {
    const timestamp = field(raw, "create_time");
    const created = timestamp === null ? NaN : Number(timestamp);
    if (this.endTime !== null && Number.isFinite(created) && created > this.endTime) {
      return false;
    }
    if (
      this.selection?.startTime !== undefined &&
      (!Number.isFinite(created) || created < this.selection.startTime)
    )
      return false;
    return true;
  }

  private restoreCursor(encoded: string): string {
    let cursor: z.infer<typeof CursorSchema>;
    try {
      if (encoded.length > 8192) throw new Error("Oversized cursor");
      cursor = CursorSchema.parse(JSON.parse(Buffer.from(encoded, "base64url").toString()));
    } catch {
      throw new Error("Invalid Lark history cursor");
    }
    if (cursor.invocationId !== this.context.invocationId)
      throw new Error("Lark history cursor belongs to a different invocation");
    if (cursor.selection !== this.selectionKey())
      throw new Error("Lark history cursor belongs to a different query");
    if (this.selection && cursor.endTime !== undefined) this.endTime = cursor.endTime;
    return cursor.token;
  }

  private requireResolvedScope(): void {
    if (this.selection?.scope === "group" || this.selection?.threadId) return;
    if (
      this.context.historyScope === "unresolved" ||
      this.context.historyScope !== deriveLarkHistoryScope(this.context)
    )
      throw new Error("history_scope_unresolved");
    if (this.selection?.scope === "topic" && this.context.historyScope !== "topic")
      throw new Error("history_scope_unresolved");
  }

  private queryThread(): string | null {
    return this.selection?.scope === "group"
      ? null
      : (this.selection?.threadId ?? this.context.threadId);
  }

  private selectionKey(): string | undefined {
    return this.selection
      ? JSON.stringify([
          this.selection.scope,
          this.queryThread(),
          this.selection.startTime ?? null,
          this.selection.endTime ?? null,
        ])
      : undefined;
  }
}
