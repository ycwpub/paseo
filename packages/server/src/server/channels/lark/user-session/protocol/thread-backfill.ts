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
import {
  ThreadBackfillStateSchema,
  type ThreadBackfillState,
  type ThreadBackfillStateStore,
} from "./thread-backfill-store.js";

export const messageMillis = (message: LarkIncomingMessage): number =>
  message.createTime > 0 && message.createTime < 1e12
    ? message.createTime * 1000
    : message.createTime;

const positions = (start: number, end: number) =>
  Array.from({ length: end - start + 1 }, (_, index) => start + index);

const recent = (message: LarkIncomingMessage, sinceMs: number) =>
  !sinceMs || !messageMillis(message) || messageMillis(message) >= sinceMs;
const crossesBoundary = (messages: LarkIncomingMessage[], sinceMs: number) =>
  sinceMs > 0 &&
  messages.some((message) => messageMillis(message) > 0 && messageMillis(message) < sinceMs);
interface RootIndex {
  end: number;
  ids: Set<string>;
}

/** Ordinary groups expose threads only by root ID. Index IDs once, then refresh
 * their metadata so a first reply to an old root cannot fall behind the cursor.
 * Keep only IDs, never bodies; throw on incomplete pages so the cursor can retry. */
export class LarkThreadBackfill {
  private readonly indexes = new Map<string, RootIndex>();
  private readonly checkpoints = new Map<string, ThreadBackfillState>();
  constructor(
    private readonly request: (
      command: number,
      payload: Buffer,
      signal?: AbortSignal,
    ) => Promise<Buffer>,
    private readonly gap: () => never,
    private readonly stateStore?: ThreadBackfillStateStore,
  ) {}

  /** Automatic sync spreads old-root discovery and metadata refresh across rounds.
   * Commit only after the caller has enriched and durably observed all messages. */
  async collectIncremental(chat: LarkChatInfo, sinceMs: number, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const startedAt = Date.now();
    const topic = chat.chatMode === 2 || chat.chatMode === 3;
    const kind = topic ? "topic" : "main";
    const end = topic ? (chat.lastThreadPosition ?? 0) : chat.lastMessagePosition;
    const floor = topic ? Math.max(1, chat.threadStartPosition ?? 1) : 1;
    const saved = this.checkpoints.get(chat.id) ?? (await this.stateStore?.load(chat.id));
    const previous = saved === undefined ? undefined : ThreadBackfillStateSchema.parse(saved);
    const state: ThreadBackfillState =
      previous?.kind === kind
        ? structuredClone(previous)
        : {
            version: 1,
            kind,
            end: 0,
            sinceMs,
            ranges: [],
            roots: [],
            nextRoot: 0,
            refreshEnd: 0,
          };
    this.appendRange(state, end, floor);
    const roots = new Map(state.roots.map((root) => [root.id, root]));
    const addRoot = (id: string) => {
      if (id && !roots.has(id)) {
        const root = { id, sinceMs: state.sinceMs };
        roots.set(id, root);
        state.roots.push(root);
      }
    };
    const pending: LarkIncomingMessage[] = [];
    const pages = new Map<string, LarkIncomingMessage[]>();
    const mainPage = async (lower: number, upper: number) => {
      const key = `${lower}:${upper}`;
      let messages = pages.get(key);
      if (!messages) {
        const payload = await this.request(
          43,
          encodePullMessagesByPositionsRequest(chat.id, positions(lower, upper)),
          signal,
        );
        messages = decodePullMessagesByPositionsResponse(payload);
        if (!messages.length) this.gap();
        pages.set(key, messages);
      }
      for (const message of messages) addRoot(message.threadId);
      return messages;
    };
    // Recent main messages are never limited by the background indexing budget.
    if (!topic)
      for (let upper = end; upper >= floor; ) {
        signal?.throwIfAborted();
        const lower = Math.max(floor, upper - 99);
        const messages = await mainPage(lower, upper);
        pending.push(...messages.filter((message) => recent(message, sinceMs)));
        if (crossesBoundary(messages, sinceMs)) break;
        upper = lower - 1;
      }
    await this.indexIncremental(chat, state, end, floor, mainPage, addRoot, pending, signal);
    await this.refreshIncremental(chat, state, startedAt, pending, signal);
    return {
      messages: [...new Map(pending.map((message) => [message.messageId, message])).values()].sort(
        (a, b) =>
          messageMillis(a) - messageMillis(b) ||
          a.position - b.position ||
          a.messageId.localeCompare(b.messageId),
      ),
      commit: async () => {
        signal?.throwIfAborted();
        await this.stateStore?.save(chat.id, state);
        this.checkpoints.set(chat.id, structuredClone(state));
      },
    };
  }

  private async indexIncremental(
    chat: LarkChatInfo,
    state: ThreadBackfillState,
    end: number,
    floor: number,
    mainPage: (lower: number, upper: number) => Promise<LarkIncomingMessage[]>,
    addRoot: (id: string) => void,
    pending: LarkIncomingMessage[],
    signal?: AbortSignal,
  ) {
    for (let page = 0; page < 4 && state.ranges.length; page++) {
      signal?.throwIfAborted();
      const range = state.ranges[0]!;
      const upper = Math.min(end, range.upper);
      const lower = Math.max(floor, range.lower, upper - 99);
      if (upper < lower) {
        state.ranges.shift();
        page--;
        continue;
      }
      if (state.kind === "topic") {
        const payload = await this.request(
          8108,
          encodePullThreadsByPositionsRequest(chat.id, positions(lower, upper)),
          signal,
        );
        const threads = decodeThreadsResponse(payload);
        if (!threads.length) this.gap();
        for (const thread of threads) addRoot(thread.id);
      } else {
        pending.push(
          ...(await mainPage(lower, upper)).filter((message) => recent(message, state.sinceMs)),
        );
      }
      range.upper = lower - 1;
      if (range.upper < Math.max(floor, range.lower)) state.ranges.shift();
    }
  }

  private appendRange(state: ThreadBackfillState, end: number, floor: number) {
    if (end <= state.end) return;
    const lower = Math.max(floor, state.end + 1);
    const last = state.ranges.at(-1);
    if (last && last.upper + 1 === lower) last.upper = end;
    else if (lower <= end) state.ranges.push({ lower, upper: end });
    state.end = end;
  }

  private async refreshIncremental(
    chat: LarkChatInfo,
    state: ThreadBackfillState,
    startedAt: number,
    pending: LarkIncomingMessage[],
    signal?: AbortSignal,
  ) {
    // Rotate through known roots. Each root retains its own window while waiting
    // for its next batch, independently of the global main-message cursor.
    // Freeze the cycle's end so new IDs cannot postpone revisiting known roots.
    if (state.nextRoot >= state.refreshEnd) {
      state.nextRoot = 0;
      state.refreshEnd = state.roots.length;
    }
    const count = Math.min(400, state.refreshEnd - state.nextRoot);
    const selected = state.roots.slice(state.nextRoot, state.nextRoot + count);
    for (let offset = 0; offset < selected.length; offset += 100) {
      signal?.throwIfAborted();
      const batch = selected.slice(offset, offset + 100);
      const payload = await this.request(
        8111,
        encodePullThreadsByIdsRequest(batch.map((root) => root.id)),
        signal,
      );
      pending.push(
        ...decodeThreadRootsResponse(payload).filter((message) => recent(message, state.sinceMs)),
      );
      const threads = new Map(decodeThreadsResponse(payload).map((thread) => [thread.id, thread]));
      for (const root of batch) {
        const thread = threads.get(root.id);
        if (!thread) continue;
        pending.push(...(await this.collectReplies(chat, thread, root.sinceMs, signal)));
        root.sinceMs = Math.max(root.sinceMs, startedAt - 30_000);
      }
    }
    state.nextRoot += count;
  }

  async collect(
    chat: LarkChatInfo,
    sinceMs: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const topicGroup = chat.chatMode === 2 || chat.chatMode === 3;
    const previous = this.indexes.get(chat.id);
    const index = {
      end: topicGroup ? (chat.lastThreadPosition ?? 0) : chat.lastMessagePosition,
      ids: new Set(previous?.ids ?? []),
    };
    const pending = topicGroup
      ? await this.indexTopics(chat, index, previous, signal)
      : await this.indexMain(chat, sinceMs, index, previous, signal);
    // A complete root index can be retained after a reply failure: every retry
    // still refreshes metadata, independently of the main-chat timestamp.
    this.indexes.set(chat.id, index);
    const ids = [...index.ids];
    for (let offset = 0; offset < ids.length; offset += 100) {
      signal?.throwIfAborted();
      const payload = await this.request(
        8111,
        encodePullThreadsByIdsRequest(ids.slice(offset, offset + 100)),
        signal,
      );
      pending.push(
        ...decodeThreadRootsResponse(payload).filter((message) => recent(message, sinceMs)),
      );
      for (const thread of decodeThreadsResponse(payload))
        pending.push(...(await this.collectReplies(chat, thread, sinceMs, signal)));
    }
    return [...new Map(pending.map((message) => [message.messageId, message])).values()].sort(
      (a, b) =>
        messageMillis(a) - messageMillis(b) ||
        a.position - b.position ||
        a.messageId.localeCompare(b.messageId),
    );
  }

  private async indexMain(
    chat: LarkChatInfo,
    sinceMs: number,
    index: RootIndex,
    previous?: RootIndex,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const pending: LarkIncomingMessage[] = [];
    // Always overlap one page for main messages; a new root may have arrived during
    // the previous fetch. On first use, discover roots beyond the time boundary.
    for (let upper = index.end; upper > 0; ) {
      signal?.throwIfAborted();
      const lower = Math.max(1, upper - 99);
      const payload = await this.request(
        43,
        encodePullMessagesByPositionsRequest(chat.id, positions(lower, upper)),
        signal,
      );
      const messages = decodePullMessagesByPositionsResponse(payload);
      if (!messages.length) this.gap();
      for (const message of messages) if (message.threadId) index.ids.add(message.threadId);
      pending.push(...messages.filter((message) => recent(message, sinceMs)));
      if (previous && lower <= previous.end && crossesBoundary(messages, sinceMs)) break;
      upper = lower - 1;
    }
    return pending;
  }

  private async indexTopics(
    chat: LarkChatInfo,
    index: RootIndex,
    previous?: RootIndex,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const floor = Math.max(1, chat.threadStartPosition ?? 1);
    for (let upper = index.end; upper >= floor; ) {
      signal?.throwIfAborted();
      const lower = Math.max(floor, upper - 99);
      const payload = await this.request(
        8108,
        encodePullThreadsByPositionsRequest(chat.id, positions(lower, upper)),
        signal,
      );
      const threads = decodeThreadsResponse(payload);
      if (!threads.length) this.gap();
      for (const thread of threads) index.ids.add(thread.id);
      if (previous && lower <= previous.end) break;
      upper = lower - 1;
    }
    return [];
  }

  private async collectReplies(
    chat: LarkChatInfo,
    thread: LarkThreadInfo,
    sinceMs: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const updated = Number(thread.updateTime ?? 0);
    const updatedMs = updated > 0 && updated < 1e12 ? updated * 1000 : updated;
    if (sinceMs && updatedMs && updatedMs < sinceMs) return [];
    const pending: LarkIncomingMessage[] = [];
    // Ordinary group replies start at zero; the root stays in the main chat.
    const first = Math.max(0, thread.messageStartPosition ?? 0);
    for (let upper = thread.lastMessagePosition ?? 0; upper >= first; ) {
      signal?.throwIfAborted();
      const lower = Math.max(first, upper - 99);
      const messages = await this.history(chat.id, thread.id, upper, upper - lower + 1, signal);
      if (!messages.length) this.gap();
      for (const message of messages) {
        message.chatId = chat.id;
        message.chatType ||= chat.type;
        message.threadId ||= thread.id;
        message.rootId ||= thread.rootMessageId || thread.id;
      }
      pending.push(...messages.filter((message) => recent(message, sinceMs)));
      if (crossesBoundary(messages, sinceMs)) break;
      upper = lower - 1;
    }
    return pending;
  }

  async history(
    chatId: string,
    threadId: string,
    beforePosition: number,
    limit: number,
    signal?: AbortSignal,
  ): Promise<LarkIncomingMessage[]> {
    const end = Math.max(0, Math.floor(beforePosition));
    const start = Math.max(0, end - Math.min(100, Math.max(1, Math.floor(limit))) + 1);
    const payload = await this.request(
      8109,
      encodePullThreadMessagesRequest(chatId, threadId, positions(start, end)),
      signal,
    );
    return decodeThreadMessagesResponse(payload).sort((a, b) => a.position - b.position);
  }
}
