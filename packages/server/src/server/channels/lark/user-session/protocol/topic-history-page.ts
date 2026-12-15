import protobuf from "protobufjs";
import { z } from "zod";
import {
  decodePullMessagesByIdsResponse,
  decodeThreadMessagesResponse,
  decodeThreadRootsResponse,
  decodeThreadsResponse,
  encodePullMessagesByIdsRequest,
  encodePullThreadMessagesRequest,
  encodePullThreadsByIdsRequest,
  type LarkIncomingMessage,
} from "./proto.js";

const MAX_TOKEN = 4096;
const MAX_POSITION = 0x7fffffff;
const REQUEST_BUDGET = 32;
const id = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/);
const position = z.number().int().min(0).max(MAX_POSITION);
const scanPosition = z.number().int().min(-1).max(MAX_POSITION);
const cursorSchema = z
  .object({
    v: z.literal(1),
    chatId: id,
    threadId: id,
    rootId: id,
    floor: position,
    end: scanPosition,
    upper: scanPosition,
  })
  .strict()
  .refine((s) => s.floor <= s.upper && s.upper <= s.end);
type Cursor = z.infer<typeof cursorSchema>;

export interface TopicHistoryPageInput {
  chatId: string;
  threadId: string;
  limit: number;
  token?: string;
  signal?: AbortSignal;
}

export interface TopicHistoryPage {
  messages: LarkIncomingMessage[];
  nextToken: string | null;
}

interface Reader {
  request(command: number, payload: Buffer, signal?: AbortSignal): Promise<Buffer>;
  error(code: string, message: string): Error;
}

function responseScope(payload: Buffer) {
  const reader = protobuf.Reader.create(payload);
  let chatId = "",
    threadId = "";
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (tag === 18) chatId = reader.string();
    else if (tag === 58) threadId = reader.string();
    else reader.skipType(tag & 7);
  }
  return { chatId, threadId };
}

/** Root first, then bounded descending reply ranges. A token freezes the initial
 * upper bound and contains no message bodies or process-local state. */
export async function readTopicHistoryPage(
  input: TopicHistoryPageInput,
  reader: Reader,
): Promise<TopicHistoryPage> {
  return new TopicHistoryPageReader(input, reader).read();
}

/** One page only. Continuations reconstruct all state and revalidate metadata. */
class TopicHistoryPageReader {
  private state!: Cursor;
  private readonly messages: LarkIncomingMessage[] = [];
  private readonly limit: number;
  private requests = 0;

  constructor(
    private readonly input: TopicHistoryPageInput,
    private readonly reader: Reader,
  ) {
    this.limit = Math.min(100, input.limit);
  }

  private invalid(): never {
    throw this.reader.error("LARK_HISTORY_CURSOR_INVALID", "Invalid topic history cursor or input");
  }

  private incomplete(): never {
    throw this.reader.error(
      "LARK_THREAD_INCOMPLETE",
      "Incomplete or foreign topic history response",
    );
  }

  private parseInput(): Cursor | undefined {
    const { chatId, threadId, limit, token, signal } = this.input;
    signal?.throwIfAborted();
    if (
      !id.safeParse(chatId).success ||
      !id.safeParse(threadId).success ||
      !Number.isSafeInteger(limit) ||
      limit < 1
    )
      this.invalid();
    if (token === undefined) return undefined;
    if (token.length > MAX_TOKEN || !/^[A-Za-z0-9_-]+$/.test(token)) this.invalid();
    let saved: Cursor;
    try {
      const bytes = Buffer.from(token, "base64url");
      if (bytes.toString("base64url") !== token) this.invalid();
      saved = cursorSchema.parse(JSON.parse(bytes.toString("utf8")));
    } catch {
      return this.invalid();
    }
    if (saved.chatId !== chatId || saved.threadId !== threadId) this.invalid();
    return saved;
  }

  private async request(command: number, payload: Buffer) {
    this.input.signal?.throwIfAborted();
    this.requests++;
    const result = await this.reader.request(command, payload, this.input.signal);
    this.input.signal?.throwIfAborted();
    return result;
  }

  private async metadata(saved?: Cursor) {
    // Never use a caller's cursor as evidence of channel membership.
    const payload = await this.request(8111, encodePullThreadsByIdsRequest([this.input.threadId]));
    const threads = decodeThreadsResponse(payload);
    const thread = threads[0];
    if (
      threads.length !== 1 ||
      !thread ||
      thread.id !== this.input.threadId ||
      thread.channelId !== this.input.chatId
    )
      this.incomplete();
    const rootId = thread.rootMessageId || thread.id;
    const end = thread.lastMessagePosition ?? 0;
    const floor = thread.messageStartPosition ?? 0;
    if (
      !id.safeParse(rootId).success ||
      !scanPosition.safeParse(end).success ||
      !position.safeParse(floor).success
    )
      this.incomplete();
    if (saved && (saved.rootId !== rootId || saved.end > end || saved.floor > floor))
      this.incomplete();
    this.state = saved ?? {
      v: 1,
      chatId: this.input.chatId,
      threadId: this.input.threadId,
      rootId,
      floor,
      end,
      upper: end,
    };
    this.state.floor = Math.max(this.state.floor, floor);
    const roots = decodeThreadRootsResponse(payload);
    if (roots.length > 1 || roots.some((m) => m.messageId !== rootId)) this.incomplete();
    return roots.map((message) => this.source(message))[0];
  }

  private source(message: LarkIncomingMessage) {
    if (
      !message.messageId ||
      (message.chatId && message.chatId !== this.input.chatId) ||
      (message.threadId && message.threadId !== this.input.threadId) ||
      (message.rootId && message.rootId !== this.state.rootId)
    )
      this.incomplete();
    message.chatId = this.input.chatId;
    message.threadId = this.input.threadId;
    message.rootId = this.state.rootId;
    return message;
  }

  private async readRoot(root?: LarkIncomingMessage) {
    if (!root) {
      const fallback = decodePullMessagesByIdsResponse(
        await this.request(8, encodePullMessagesByIdsRequest([this.state.rootId])),
      );
      if (fallback.length !== 1 || fallback[0]?.messageId !== this.state.rootId) this.incomplete();
      root = this.source(fallback[0]!);
    }
    this.messages.push(root);
  }

  private validatePositions(page: LarkIncomingMessage[], positions: number[], lower: number) {
    const present = new Set(page.map((m) => m.position));
    if (
      page.length > positions.length ||
      present.size !== page.length ||
      new Set(page.map((m) => m.messageId)).size !== page.length ||
      page.some(
        (m) => !Number.isInteger(m.position) || m.position < lower || m.position > this.state.upper,
      ) ||
      // An omitted zero scalar also describes a root-only topic. Positive
      // advertised positions must be present; never mark a partial read complete.
      positions.some((p) => p !== 0 && !present.has(p))
    )
      this.incomplete();
  }

  private async readReplies() {
    const lower = Math.max(
      this.state.floor,
      this.state.upper - (this.limit - this.messages.length) + 1,
    );
    const positions = Array.from({ length: this.state.upper - lower + 1 }, (_, i) => lower + i);
    const replies = await this.request(
      8109,
      encodePullThreadMessagesRequest(this.input.chatId, this.input.threadId, positions),
    );
    const scope = responseScope(replies);
    if (
      (scope.chatId && scope.chatId !== this.input.chatId) ||
      (scope.threadId && scope.threadId !== this.input.threadId)
    )
      this.incomplete();
    const page = decodeThreadMessagesResponse(replies).sort((a, b) => a.position - b.position);
    this.validatePositions(page, positions, lower);
    this.messages.push(
      ...page.map((m) => this.source(m)).filter((m) => m.messageId !== this.state.rootId),
    );
    this.state.upper = lower - 1;
  }

  async read(): Promise<TopicHistoryPage> {
    const saved = this.parseInput();
    const root = await this.metadata(saved);
    if (!saved) await this.readRoot(root);
    while (this.messages.length < this.limit && this.state.upper >= this.state.floor) {
      if (this.requests >= REQUEST_BUDGET) break;
      await this.readReplies();
    }
    this.input.signal?.throwIfAborted();
    const nextToken =
      this.state.upper < this.state.floor
        ? null
        : Buffer.from(JSON.stringify(cursorSchema.parse(this.state))).toString("base64url");
    if (nextToken && (nextToken.length > MAX_TOKEN || nextToken === this.input.token))
      this.incomplete();
    return { messages: this.messages, nextToken };
  }
}
