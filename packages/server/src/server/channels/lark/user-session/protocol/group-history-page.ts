import protobuf from "protobufjs";
import { z } from "zod";
import {
  decodePullMessagesByPositionsResponse,
  decodeThreadMessagesResponse,
  decodeThreadRootsResponse,
  decodeThreadsResponse,
  encodePullMessagesByPositionsRequest,
  encodePullThreadMessagesRequest,
  encodePullThreadsByIdsRequest,
  encodePullThreadsByPositionsRequest,
  type LarkChatInfo,
  type LarkIncomingMessage,
  type LarkThreadInfo,
} from "./proto.js";

const MAX_TOKEN = 4096;
const MAX_POSITION = 0x7fffffff;
const QUEUE_SIZE = 8;
// Plus the chat lookup: at most 32 gateway requests, each using the native 15s timeout.
const REQUEST_BUDGET = 31;
const id = z.string().regex(/^[A-Za-z0-9_:-]{1,128}$/);
const position = z.number().int().min(0).max(MAX_POSITION);
const scanPosition = z.number().int().min(-1).max(MAX_POSITION);
const activeSchema = z
  .object({
    id,
    rootId: id,
    floor: position,
    end: position,
    upper: position,
  })
  .strict()
  .refine((s) => s.floor <= s.upper && s.upper <= s.end);
const cursorSchema = z
  .object({
    v: z.literal(1),
    chatId: id,
    mode: z.enum(["p2p", "main", "topic"]),
    mainEnd: scanPosition,
    mainUpper: scanPosition,
    topicEnd: scanPosition,
    topicUpper: scanPosition,
    topicFloor: position,
    queue: z.array(id).max(QUEUE_SIZE),
    active: activeSchema.nullable(),
  })
  .strict()
  .refine(
    (s) =>
      s.mainUpper <= s.mainEnd &&
      s.topicUpper <= s.topicEnd &&
      (s.topicUpper === -1 || s.topicUpper >= s.topicFloor) &&
      new Set(s.queue).size === s.queue.length &&
      !s.queue.includes(s.active?.id ?? "") &&
      (s.mode === "topic" || (s.topicEnd === -1 && s.topicUpper === -1)) &&
      (s.mode !== "p2p" || (!s.queue.length && !s.active)),
  );
type Cursor = z.infer<typeof cursorSchema>;

export interface GroupHistoryPageInput {
  chatId: string;
  limit: number;
  token?: string;
  signal?: AbortSignal;
}
interface Reader {
  lookupChat(chatId: string, signal?: AbortSignal): Promise<LarkChatInfo | undefined>;
  request(command: number, payload: Buffer, signal?: AbortSignal): Promise<Buffer>;
  error(code: string, message: string): Error;
}
const range = (lower: number, upper: number) =>
  Array.from({ length: upper - lower + 1 }, (_, i) => lower + i);
const chatMode = (chat: LarkChatInfo): Cursor["mode"] => {
  if (chat.type === 1) return "p2p";
  return chat.chatMode === 2 || chat.chatMode === 3 ? "topic" : "main";
};
const finished = (s: Cursor) =>
  s.mainUpper === -1 && s.topicUpper === -1 && !s.queue.length && !s.active;

/** Inspect the response envelope too: entity-level chat IDs must not mask a foreign
 * thread response. Directory map keys are its protocol positions, not root times. */
function responseScope(payload: Buffer, directory: boolean) {
  const reader = protobuf.Reader.create(payload);
  const positions: number[] = [];
  const threads: LarkThreadInfo[] = [];
  let chatId = "",
    threadId = "";
  while (reader.pos < reader.len) {
    const tag = reader.uint32();
    if (!directory && tag === 18) chatId = reader.string();
    else if (!directory && tag === 58) threadId = reader.string();
    else if (directory && tag === 10) {
      const entry = protobuf.Reader.create(reader.bytes());
      let key = 0;
      let value: Uint8Array | undefined;
      while (entry.pos < entry.len) {
        const field = entry.uint32();
        if (field === 8) key = entry.int32();
        else if (field === 18) value = entry.bytes();
        else entry.skipType(field & 7);
      }
      positions.push(key);
      if (value) {
        // 8108 has int32 map keys, unlike 8111's string keys. Reuse the entity
        // decoder by wrapping the unchanged Thread bytes in an ID-map entry.
        const wrapper = protobuf.Writer.create()
          .uint32(10)
          .fork()
          .uint32(10)
          .string("")
          .uint32(18)
          .bytes(value)
          .ldelim()
          .finish();
        threads.push(...decodeThreadsResponse(Buffer.from(wrapper)));
      }
    } else reader.skipType(tag & 7);
  }
  return { chatId, threadId, positions, threads };
}

/** Stateless, position-based traversal. Bodies are never placed in the token.
 * Drain each bounded root queue before scanning again, including ancient roots.
 * A cursor freezes scan ends; start a new traversal to include subsequent arrivals. */
export async function readGroupHistoryPage(input: GroupHistoryPageInput, reader: Reader) {
  return new LarkGroupHistoryPageReader(input, reader).read();
}

/** One invocation only; all resumable state is serialized in the returned token. */
export class LarkGroupHistoryPageReader {
  private state!: Cursor;
  private chat!: LarkChatInfo;
  private readonly messages: LarkIncomingMessage[] = [];
  private readonly limit: number;
  private requests = 0;
  private verifiedActive = false;

  constructor(
    private readonly input: GroupHistoryPageInput,
    private readonly reader: Reader,
  ) {
    this.limit = Math.min(100, input.limit);
  }

  private invalid(): never {
    throw this.reader.error("LARK_HISTORY_CURSOR_INVALID", "Invalid group history cursor or input");
  }

  private incomplete(): never {
    throw this.reader.error(
      "LARK_HISTORY_INCOMPLETE",
      "Incomplete or foreign group history response",
    );
  }

  private parseInput(): Cursor | undefined {
    const { chatId, limit, token, signal } = this.input;
    signal?.throwIfAborted();
    if (!id.safeParse(chatId).success || !Number.isSafeInteger(limit) || limit < 1) this.invalid();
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
    if (saved.chatId !== chatId || finished(saved)) this.invalid();
    return saved;
  }

  private nativePosition(n: number, allowEnd = false): number {
    if (!(allowEnd ? scanPosition : position).safeParse(n).success) this.incomplete();
    return n;
  }

  private initialState(chat: LarkChatInfo, saved?: Cursor): Cursor {
    const mode = chatMode(chat);
    const mainEnd = this.nativePosition(chat.lastMessagePosition, true);
    const topicEnd =
      mode === "topic" ? this.nativePosition(chat.lastThreadPosition ?? 0, true) : -1;
    const topicFloor = mode === "topic" ? this.nativePosition(chat.threadStartPosition ?? 0) : 0;
    if (
      saved &&
      (saved.mode !== mode ||
        saved.mainEnd > mainEnd ||
        saved.topicEnd > topicEnd ||
        saved.topicFloor > topicFloor)
    )
      this.invalid();
    const state: Cursor = saved ?? {
      v: 1,
      chatId: chat.id,
      mode,
      mainEnd,
      mainUpper: mainEnd,
      topicEnd,
      topicUpper: topicEnd >= topicFloor ? topicEnd : -1,
      topicFloor,
      queue: [],
      active: null,
    };
    state.topicFloor = Math.max(state.topicFloor, topicFloor);
    if (state.topicUpper < state.topicFloor) state.topicUpper = -1;
    return state;
  }

  async read() {
    const saved = this.parseInput();
    const chat = await this.reader.lookupChat(this.input.chatId, this.input.signal);
    this.input.signal?.throwIfAborted();
    if (!chat || chat.id !== this.input.chatId) this.incomplete();
    this.chat = chat;
    this.state = this.initialState(chat, saved);
    while (this.messages.length < this.limit && !finished(this.state)) {
      if (this.requests >= REQUEST_BUDGET) break;
      await this.step();
    }
    this.input.signal?.throwIfAborted();
    const nextToken = finished(this.state)
      ? null
      : Buffer.from(JSON.stringify(cursorSchema.parse(this.state))).toString("base64url");
    if (nextToken && (nextToken.length > MAX_TOKEN || nextToken === this.input.token))
      this.incomplete();
    return { messages: this.messages, nextToken };
  }

  private async request(command: number, payload: Buffer) {
    this.input.signal?.throwIfAborted();
    this.requests++;
    const result = await this.reader.request(command, payload, this.input.signal);
    this.input.signal?.throwIfAborted();
    return result;
  }

  private source(message: LarkIncomingMessage, thread?: { id: string; rootId: string }) {
    if (!message.messageId || (message.chatId && message.chatId !== this.chat.id))
      this.incomplete();
    message.chatId = this.chat.id;
    message.chatType ||= this.chat.type;
    if (thread) {
      if (
        (message.threadId && message.threadId !== thread.id) ||
        (message.rootId && message.rootId !== thread.rootId)
      )
        this.incomplete();
      message.threadId = thread.id;
      message.rootId = thread.rootId;
    }
    return message;
  }

  private pagePositions(
    page: LarkIncomingMessage[],
    lower: number,
    end: number,
    optionalZero = false,
  ) {
    if (
      page.length > end - lower + 1 ||
      new Set(page.map((m) => m.messageId)).size !== page.length ||
      new Set(page.map((m) => m.position)).size !== page.length ||
      page.some((m) => !Number.isInteger(m.position) || m.position < lower || m.position > end)
    )
      this.incomplete();
    const present = new Set(page.map((m) => m.position));
    // Zero can be absent in a main chat; never drop an advertised positive range
    // on an incomplete response. Keep the caller's token retryable instead.
    if (range(lower, end).some((p) => !(optionalZero && p === 0) && !present.has(p)))
      this.incomplete();
  }

  private async metadata(threadId: string, required: boolean) {
    const payload = await this.request(8111, encodePullThreadsByIdsRequest([threadId]));
    const threads = decodeThreadsResponse(payload);
    if (threads.some((t) => t.id !== threadId) || threads.length > 1) this.incomplete();
    const thread = threads[0];
    if (!thread) {
      if (required || decodeThreadRootsResponse(payload).length) this.incomplete();
      return undefined;
    }
    // Do not trust a resumed token to establish channel membership.
    const rootId = thread.rootMessageId || thread.id;
    if (thread.channelId !== this.chat.id || !id.safeParse(rootId).success) this.incomplete();
    this.nativePosition(thread.lastMessagePosition ?? 0);
    this.nativePosition(thread.messageStartPosition ?? 0);
    const roots = decodeThreadRootsResponse(payload);
    if (roots.length > 1 || roots.some((m) => m.messageId !== rootId)) this.incomplete();
    for (const root of roots) this.source(root, { id: thread.id, rootId });
    return { thread, root: roots[0] };
  }

  private activate(thread: LarkThreadInfo): Cursor["active"] {
    const floor = thread.messageStartPosition ?? 0;
    const end = thread.lastMessagePosition ?? 0;
    return floor > end
      ? null
      : { id: thread.id, rootId: thread.rootMessageId || thread.id, floor, end, upper: end };
  }

  private async step() {
    if (this.state.active) {
      if (!this.verifiedActive) return this.verifyActive(this.state.active);
      return this.readReplies(this.state.active);
    }
    if (this.state.queue.length) return this.readQueuedRoot();
    if (this.state.mainUpper >= 0) return this.readMain();
    return this.readTopics();
  }

  private async verifyActive(active: NonNullable<Cursor["active"]>) {
    const result = await this.metadata(active.id, true);
    if (
      !result ||
      (result.thread.rootMessageId || result.thread.id) !== active.rootId ||
      active.end > (result.thread.lastMessagePosition ?? 0)
    )
      this.incomplete();
    const floor = result.thread.messageStartPosition ?? 0;
    if (active.floor > floor) this.invalid();
    active.floor = Math.max(active.floor, floor);
    this.verifiedActive = true;
    if (active.upper < active.floor) this.state.active = null;
  }

  private async readReplies(active: NonNullable<Cursor["active"]>) {
    const lower = Math.max(active.floor, active.upper - (this.limit - this.messages.length) + 1);
    const payload = await this.request(
      8109,
      encodePullThreadMessagesRequest(this.chat.id, active.id, range(lower, active.upper)),
    );
    const scope = responseScope(payload, false);
    if (
      (scope.chatId && scope.chatId !== this.chat.id) ||
      (scope.threadId && scope.threadId !== active.id)
    )
      this.incomplete();
    const page = decodeThreadMessagesResponse(payload);
    this.pagePositions(page, lower, active.upper, true);
    this.messages.push(
      ...page.map((m) => this.source(m, active)).filter((m) => m.messageId !== active.rootId),
    );
    active.upper = lower - 1;
    if (active.upper < active.floor) this.state.active = null;
  }

  private async readQueuedRoot() {
    const result = await this.metadata(this.state.queue[0]!, this.state.mode === "topic");
    // Missing ordinary pseudo threads are valid main messages, already emitted.
    this.state.queue.shift();
    if (!result) return;
    if (this.state.mode === "topic") this.messages.push(result.root ?? this.incomplete());
    this.state.active = this.activate(result.thread);
    this.verifiedActive = true;
  }

  private mainRoots(page: LarkIncomingMessage[]) {
    return [
      ...new Set(
        page
          .filter((m) => m.threadId && (!m.rootId || m.rootId === m.messageId))
          .map((m) => m.threadId),
      ),
    ];
  }

  private async readMain() {
    const state = this.state;
    const count = Math.min(
      this.limit - this.messages.length,
      state.mode === "main" ? QUEUE_SIZE : 100,
    );
    const lower = Math.max(0, state.mainUpper - count + 1);
    const payload = await this.request(
      43,
      encodePullMessagesByPositionsRequest(this.chat.id, range(lower, state.mainUpper)),
    );
    const page = decodePullMessagesByPositionsResponse(payload);
    this.pagePositions(page, lower, state.mainUpper, true);
    this.messages.push(...page.map((m) => this.source(m)));
    if (state.mode === "main") state.queue = this.mainRoots(page);
    if (state.queue.some((rootId) => !id.safeParse(rootId).success)) this.incomplete();
    state.mainUpper = lower - 1;
  }

  private async readTopics() {
    const state = this.state;
    const lower = Math.max(state.topicFloor, state.topicUpper - QUEUE_SIZE + 1);
    const payload = await this.request(
      8108,
      encodePullThreadsByPositionsRequest(this.chat.id, range(lower, state.topicUpper)),
    );
    const scope = responseScope(payload, true);
    const threads = scope.threads;
    if (
      threads.length !== scope.positions.length ||
      threads.length > QUEUE_SIZE ||
      new Set(scope.positions).size !== scope.positions.length ||
      scope.positions.some((p) => p < lower || p > state.topicUpper)
    )
      this.incomplete();
    const present = new Set(scope.positions);
    if (range(lower, state.topicUpper).some((p) => p !== 0 && !present.has(p))) this.incomplete();
    for (const thread of threads) {
      if (
        thread.channelId !== this.chat.id ||
        !id.safeParse(thread.id).success ||
        state.queue.includes(thread.id)
      )
        this.incomplete();
      state.queue.push(thread.id);
    }
    state.topicUpper = lower > state.topicFloor ? lower - 1 : -1;
  }
}
