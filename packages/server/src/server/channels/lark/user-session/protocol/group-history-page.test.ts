import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket, type LarkIncomingMessage } from "./proto.js";

// Independent wire fields from thread-backfill.e2e.test.ts, not the reader schema.
const root = protobuf.parse(
  readFileSync(new URL("./lark.proto", import.meta.url), "utf8") +
    `
  message historyFixture {
    message Thread { string id=1; string channelId=2; int64 updateTime=6; string rootMessageId=7; int32 lastMessagePosition=9; int32 messageStartPosition=13; }
    message IdsRequest { repeated string threadIds=1; int32 lastMessageCount=2; }
    message IdsResponse { map<string,Thread> threads=1; map<string,entities.Message> rootMessages=2; }
    message DirectoryRequest { string channelId=1; repeated int32 positions=3; int32 lastMessageCount=10; }
    message DirectoryResponse { map<int32,Thread> threads=1; }
    message RepliesRequest { string threadId=1; repeated int32 positions=2; string channelId=9; }
    message RepliesResponse { map<int32,entities.Message> messages=1; string channelId=2; string threadId=7; }
    message CardContent { string cardId=25; }
    message CardRequest { repeated Biz bizId=2; int32 bizType=3; message Biz { string bizId=1; string hostCardId=3; } }
    message CardResponse { map<string,Result> bizResults=2; message Result { int32 errCode=1; Card card=3; } message Card { Content content=3; message Content { string card=1; } } }
  }`,
).root;
function encode(name: string, value: Record<string, unknown>) {
  const type = root.lookupType(`lark.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
}
function decode(name: string, value: Buffer) {
  const type = root.lookupType(`lark.${name}`);
  return type.toObject(type.decode(value), { longs: String });
}
const credentials = {
  region: "feishu" as const,
  userId: "1",
  cookies: { session: "fixture" },
  savedAt: 1,
  appKey: "key",
  csrfToken: "csrf",
  deviceId: "d",
  webAppId: "1",
};
const tokenFor = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function fixture(
  options: {
    mode?: number;
    type?: number;
    mainEnd?: number;
    topicEnd?: number;
    topicFloor?: number;
    replyEnd?: number;
    replyFloor?: number;
    channelId?: string;
    missingMetadata?: boolean;
    badMain?: boolean;
    badReply?: boolean;
    badEnvelope?: boolean;
    failReply?: boolean;
    sparse?: boolean;
    rootInReplies?: boolean;
    longIds?: boolean;
    sparseReplies?: boolean;
    card?: boolean;
  } = {},
) {
  const mainPages: number[][] = [],
    topicPages: number[][] = [],
    replyPages: number[][] = [];
  const commands: number[] = [];
  const message = (id: string, position: number, extra = {}) => ({
    id,
    chatId: "10",
    chatType: options.type ?? 2,
    fromId: "2",
    type: options.card ? 14 : 4,
    position,
    createTime: id.startsWith("reply") ? 1800000000 : 1700000000,
    content: options.card
      ? encode("historyFixture.CardContent", { cardId: `card-${id}` })
      : encode("messages.TextContent", { text: id }),
    ...extra,
  });
  const threadId = (p: number) =>
    options.longIds ? `topic-${p}-` + "x".repeat(100) : `topic-${p}`;
  const mainThreadId = (p: number) => {
    if (options.type === 1 || options.mode === 2 || options.mode === 3) return "";
    return p === 0 ? "old-root" : `pseudo-${p}`;
  };
  const thread = (id: string) => ({
    id,
    channelId: options.channelId ?? "10",
    rootMessageId: id,
    lastMessagePosition: options.replyEnd ?? 205,
    messageStartPosition: options.replyFloor ?? 0,
    updateTime: 1700000000, // Stale root metadata must not cut off newer replies.
  });
  const fetcher = vi.fn(async (_url: unknown, init?: RequestInit) => {
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
    const command = packet.cmd!;
    commands.push(command);
    let payload: Buffer;
    if (command === 64) {
      payload = encode("chats.PullChatsByIdsResponse", {
        chats: {
          "10": {
            id: "10",
            type: options.type ?? 2,
            chatMode: options.mode ?? 1,
            lastMessagePosition: options.mainEnd ?? 205,
            lastThreadPosition: options.topicEnd ?? 0,
            threadStartPosition: options.topicFloor ?? 0,
          },
        },
      });
    } else if (command === 43) {
      const positions = decode("messages.PullMessagesByPositionsRequest", packet.payload!)
        .positions as number[];
      mainPages.push(positions);
      payload = encode("messages.PullMessagesByPositionsResponse", {
        messages: Object.fromEntries(
          (options.sparse ? [] : positions).map((p) => [
            p,
            message(`main-${p}`, options.badMain ? 999999 : p, {
              threadId: mainThreadId(p),
            }),
          ]),
        ),
      });
    } else if (command === 8108) {
      const positions = decode("historyFixture.DirectoryRequest", packet.payload!)
        .positions as number[];
      topicPages.push(positions);
      payload = encode("historyFixture.DirectoryResponse", {
        threads: Object.fromEntries(positions.map((p) => [p, thread(threadId(p))])),
      });
    } else if (command === 8111) {
      const ids = decode("historyFixture.IdsRequest", packet.payload!).threadIds as string[];
      const actual = ids.filter((id) => !id.startsWith("pseudo-") && !options.missingMetadata);
      payload = encode("historyFixture.IdsResponse", {
        threads: Object.fromEntries(actual.map((id) => [id, thread(id)])),
        rootMessages: Object.fromEntries(
          actual
            .filter((id) => id.startsWith("topic-"))
            .map((id) => [id, message(id, -1, { threadId: id })]),
        ),
      });
    } else if (command === 1109003) {
      const input = decode("historyFixture.CardRequest", packet.payload!).bizId as {
        bizId: string;
      }[];
      payload = encode("historyFixture.CardResponse", {
        bizResults: Object.fromEntries(
          input.map(({ bizId }) => [
            bizId,
            {
              card: {
                content: {
                  card: JSON.stringify({
                    body: { elements: [{ tag: "markdown", content: `real card ${bizId}` }] },
                  }),
                },
              },
            },
          ]),
        ),
      });
    } else {
      expect(command).toBe(8109);
      if (options.failReply) throw Error("reply failed");
      const input = decode("historyFixture.RepliesRequest", packet.payload!);
      expect(input.channelId).toBe("10");
      const positions = input.positions as number[];
      replyPages.push(positions);
      payload = encode("historyFixture.RepliesResponse", {
        channelId: options.badEnvelope ? "foreign" : "10",
        threadId: input.threadId,
        messages: Object.fromEntries(
          (options.sparseReplies ? [] : positions.toReversed()).map((p) => [
            p,
            message(
              options.rootInReplies && p === 0 ? input.threadId : `reply-${input.threadId}-${p}`,
              -3,
              {
                threadPosition: options.badReply ? 999999 : p,
              },
            ),
          ]),
        ),
      });
    }
    return new Response(new Uint8Array(encodePacket({ cmd: command, payloadType: 1, payload })));
  });
  const create = () => new LarkProtocolClient({ credentials, fetcher: fetcher as typeof fetch });
  return { create, commands, mainPages, topicPages, replyPages, fetcher };
}

async function drain(f: ReturnType<typeof fixture>, limit: number) {
  const messages: LarkIncomingMessage[] = [];
  const tokens: string[] = [];
  let token: string | undefined;
  do {
    const before = f.commands.length;
    // A new native client for every page models independent CLI processes.
    const page = await f.create().groupHistoryPage({ chatId: "10", limit, token });
    expect(page.messages.length).toBeLessThanOrEqual(Math.min(100, limit));
    expect(f.commands.length - before).toBeLessThanOrEqual(32);
    messages.push(...page.messages);
    if (page.nextToken) {
      expect(page.nextToken.length).toBeLessThanOrEqual(4096);
      expect(tokens).not.toContain(page.nextToken);
      tokens.push(page.nextToken);
    }
    token = page.nextToken ?? undefined;
  } while (token);
  expect(new Set(messages.map((m) => m.messageId)).size).toBe(messages.length);
  return { messages, tokens };
}

it("resumes all main ranges and old-root replies, including both position zeros", async () => {
  const f = fixture();
  const { messages } = await drain(f, 7);
  expect(messages).toHaveLength(412);
  expect(messages).toContainEqual(
    expect.objectContaining({ messageId: "main-0", position: 0, chatId: "10" }),
  );
  expect(messages).toContainEqual(
    expect.objectContaining({
      messageId: "reply-old-root-0",
      position: 0,
      chatId: "10",
      threadId: "old-root",
      rootId: "old-root",
    }),
  );
  expect(f.mainPages.flat().sort((a, b) => a - b)).toEqual(
    Array.from({ length: 206 }, (_, i) => i),
  );
  expect(f.replyPages.flat().sort((a, b) => a - b)).toEqual(
    Array.from({ length: 206 }, (_, i) => i),
  );
});

it.each([2, 3])(
  "reads mode %s main messages, topic roots and replies across tiny pages",
  async (mode) => {
    const f = fixture({
      mode,
      mainEnd: 1,
      topicEnd: 10,
      topicFloor: 2,
      replyEnd: 3,
      replyFloor: 1,
    });
    const { messages } = await drain(f, 1);
    expect(messages).toHaveLength(2 + 9 * 4);
    expect(f.topicPages.flat().sort((a, b) => a - b)).toEqual(
      Array.from({ length: 9 }, (_, i) => i + 2),
    );
    expect(f.replyPages.flat()).not.toContain(0);
    expect(messages.filter((m) => m.messageId.startsWith("reply"))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          chatId: "10",
          threadId: "topic-2",
          rootId: "topic-2",
          position: 1,
        }),
      ]),
    );
  },
);

it("keeps topic directory zero and reply zero", async () => {
  const f = fixture({ mode: 2, mainEnd: 0, topicEnd: 0, replyEnd: 0 });
  const { messages } = await drain(f, 1);
  expect(messages.map((m) => m.messageId)).toEqual(["main-0", "topic-0", "reply-topic-0-0"]);
  expect(f.topicPages).toEqual([[0]]);
});

it("reads p2p natively without thread commands and caps each response at 100", async () => {
  const f = fixture({ type: 1, mainEnd: 240 });
  const { messages } = await drain(f, 1000);
  expect(messages).toHaveLength(241);
  expect(new Set(f.commands)).toEqual(new Set([64, 43]));
});

it("has no overall traversal page cap", async () => {
  const f = fixture({ type: 1, mainEnd: 1100 });
  const { messages, tokens } = await drain(f, 1);
  expect(messages).toHaveLength(1101);
  expect(tokens).toHaveLength(1100);
});

it.each([
  { channelId: "foreign" },
  { badMain: true },
  { badReply: true },
  { badEnvelope: true },
  { mode: 2, missingMetadata: true },
])("rejects foreign or nonprogressing protocol data: %j", async (options) => {
  await expect(drain(fixture({ mainEnd: 0, replyEnd: 0, ...options }), 100)).rejects.toMatchObject({
    code: "LARK_HISTORY_INCOMPLETE",
  });
});

it("retains a failed reply range in the caller's unchanged token", async () => {
  const f = fixture({ mainEnd: 0, replyEnd: 3 });
  const first = await f.create().groupHistoryPage({ chatId: "10", limit: 1 });
  const token = first.nextToken!;
  await expect(
    fixture({ mainEnd: 0, replyEnd: 3, failReply: true })
      .create()
      .groupHistoryPage({ chatId: "10", limit: 2, token }),
  ).rejects.toThrow("reply failed");
  const resumed = await f.create().groupHistoryPage({ chatId: "10", limit: 2, token });
  expect(resumed.messages).toHaveLength(2);
  expect(resumed.nextToken).not.toBe(token);
});

it("validates cursor size, source, positions, queue bounds and limit before any gateway call", async () => {
  const f = fixture({ mainEnd: 3 });
  const first = await f.create().groupHistoryPage({ chatId: "10", limit: 1 });
  const state = JSON.parse(Buffer.from(first.nextToken!, "base64url").toString("utf8"));
  for (const token of [
    "!",
    "x".repeat(4097),
    tokenFor({ ...state, chatId: "foreign" }),
    tokenFor({ ...state, mainUpper: -2 }),
    tokenFor({ ...state, mainUpper: state.mainEnd + 1 }),
    tokenFor({ ...state, queue: Array(100).fill("a") }),
  ]) {
    const before = f.commands.length;
    await expect(f.create().groupHistoryPage({ chatId: "10", limit: 1, token })).rejects.toThrow();
    expect(f.commands).toHaveLength(before);
  }
  for (const limit of [0, -1, NaN, Infinity, 1.5]) {
    await expect(f.create().groupHistoryPage({ chatId: "10", limit })).rejects.toThrow();
  }
});

it("honors cancellation before lookup", async () => {
  const f = fixture();
  const signal = AbortSignal.abort(Error("stopped"));
  await expect(f.create().groupHistoryPage({ chatId: "10", limit: 10, signal })).rejects.toThrow(
    "stopped",
  );
  expect(f.commands).toEqual([]);
});

it("rechecks active thread channel ownership in a new client", async () => {
  const f = fixture({ mainEnd: 0, replyEnd: 3 });
  const first = await f.create().groupHistoryPage({ chatId: "10", limit: 2 });
  const resumed = fixture({ mainEnd: 0, replyEnd: 3, channelId: "foreign" });
  await expect(
    resumed.create().groupHistoryPage({ chatId: "10", limit: 2, token: first.nextToken! }),
  ).rejects.toMatchObject({ code: "LARK_HISTORY_INCOMPLETE" });
  expect(resumed.commands).toEqual([64, 8111]);
});

it("does not duplicate a root also returned at thread position zero", async () => {
  const f = fixture({ mode: 2, mainEnd: 0, topicEnd: 0, replyEnd: 1, rootInReplies: true });
  const { messages } = await drain(f, 1);
  expect(messages.map((m) => m.messageId)).toEqual(["main-0", "topic-0", "reply-topic-0-1"]);
});

it("rejects a forged topic floor above the native directory floor", async () => {
  const f = fixture({ mode: 2, mainEnd: 2, topicEnd: 10, topicFloor: 2 });
  const first = await f.create().groupHistoryPage({ chatId: "10", limit: 1 });
  const state = JSON.parse(Buffer.from(first.nextToken!, "base64url").toString("utf8"));
  await expect(
    f
      .create()
      .groupHistoryPage({ chatId: "10", limit: 1, token: tokenFor({ ...state, topicFloor: 8 }) }),
  ).rejects.toMatchObject({ code: "LARK_HISTORY_CURSOR_INVALID" });
});

it("group traverses true roots without replies when position zero is absent", async () => {
  const { messages } = await drain(
    fixture({ mode: 2, mainEnd: 0, topicEnd: 0, replyEnd: 0, sparseReplies: true }),
    10,
  );
  expect(messages.map((m) => m.messageId)).toEqual(["main-0", "topic-0"]);
});

it.each(["group", "topic"])(
  "%s native pages return resource card bodies rather than empty summaries",
  async (kind) => {
    const f = fixture({ mode: 2, mainEnd: 0, topicEnd: 0, replyEnd: 0, card: true });
    const client = f.create();
    const result =
      kind === "group"
        ? await client.groupHistoryPage({ chatId: "10", limit: 1 })
        : await client.threadHistoryPage({ chatId: "10", threadId: "topic-0", limit: 1 });
    expect(result.messages[0]?.content).toMatch(/^real card /u);
    expect(f.commands).toContain(1109003);
  },
);

it("does not turn incomplete main or reply pages into successful exhausted cursors", async () => {
  const f = fixture({ type: 1, mainEnd: 5000, sparse: true });
  await expect(f.create().groupHistoryPage({ chatId: "10", limit: 100 })).rejects.toMatchObject({
    code: "LARK_HISTORY_INCOMPLETE",
  });
  expect(f.commands).toHaveLength(2);
  await expect(
    drain(fixture({ mainEnd: 0, replyEnd: 3, sparseReplies: true }), 10),
  ).rejects.toMatchObject({ code: "LARK_HISTORY_INCOMPLETE" });
});

it("bounds the serialized root queue even with long native IDs", async () => {
  const f = fixture({ mode: 3, mainEnd: 0, topicEnd: 18, replyEnd: 0, longIds: true });
  const { messages } = await drain(f, 1);
  expect(messages).toHaveLength(39);
});

it("does not invoke recentHistory or live observers", async () => {
  const f = fixture({ type: 1, mainEnd: 0 });
  const client = f.create();
  const recent = vi.spyOn(client, "recentHistory").mockRejectedValue(Error("unbounded history"));
  const onMessage = vi.fn();
  Object.assign(client, { handlers: { onMessage, onStatus: vi.fn() } });
  expect((await client.groupHistoryPage({ chatId: "10", limit: 100 })).messages).toHaveLength(1);
  expect(recent).not.toHaveBeenCalled();
  expect(onMessage).not.toHaveBeenCalled();
});

it("applies the native 15-second gateway timeout without sending network traffic", async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("timeout", "TimeoutError")), ms);
    return controller.signal;
  });
  try {
    const fetcher = vi.fn(
      async (_url: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), {
            once: true,
          });
        }),
    );
    const client = new LarkProtocolClient({ credentials, fetcher: fetcher as typeof fetch });
    const result = expect(
      client.groupHistoryPage({ chatId: "10", limit: 100 }),
    ).rejects.toMatchObject({ code: "LARK_HISTORY_INCOMPLETE" });
    await vi.advanceTimersByTimeAsync(15000);
    await result;
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(15000);
  } finally {
    timeout.mockRestore();
    vi.useRealTimers();
  }
});
