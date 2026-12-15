import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket, type LarkIncomingMessage } from "./proto.js";

// Independent wire fields, including omitted proto3 zero reply positions.
const wire = protobuf.parse(`syntax = "proto3";
  message Thread { string id=1; string channelId=2; string rootMessageId=7; int32 lastMessagePosition=9; int32 messageStartPosition=13; }
  message IdsRequest { repeated string threadIds=1; int32 lastMessageCount=2; }
  message IdsResponse { map<string,Thread> threads=1; map<string,Message> rootMessages=2; }
  message RepliesRequest { string threadId=1; repeated int32 positions=2; string channelId=9; }
  message RepliesResponse { map<int32,Message> messages=1; string channelId=2; string threadId=7; }
  message GetRequest { repeated string messageIds=1; }
  message GetResponse { map<string,Message> messages=1; }
  message Message { string id=1; int32 type=2; string fromId=3; int64 createTime=4; bytes content=5; string rootId=8; string parentId=9; string chatId=10; int32 position=13; string threadId=20; int32 threadPosition=28; int32 chatType=46; }
  message Text { string text=1; }
`).root;

function encode(name: string, value: Record<string, unknown>) {
  const type = wire.lookupType(name);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
}

function decode(name: string, value: Buffer) {
  const type = wire.lookupType(name);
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

interface FixtureOptions {
  end?: number;
  floor?: number;
  metadata?: Record<string, unknown>;
  omitRoots?: boolean;
  roots?: Record<string, unknown>;
  fallback?: Record<string, unknown>;
  emptyReplies?: boolean;
  omitMetadata?: boolean;
  rootAt?: number;
  envelope?: Record<string, unknown>;
  replies?: Record<string, unknown>;
  abort?: AbortController;
}

function fixture(options: FixtureOptions = {}) {
  const commands: number[] = [];
  const replyPages: number[][] = [];
  const message = (id: string, extra: Record<string, unknown> = {}) => ({
    id,
    type: 4,
    fromId: "2",
    createTime: 1800000000,
    content: encode("Text", { text: id }),
    chatId: "10",
    chatType: 2,
    threadId: "topic",
    rootId: "true-root",
    ...extra,
  });
  const fetcher: typeof fetch = async (_url, init) => {
    const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
    const command = packet.cmd!;
    commands.push(command);
    let payload: Buffer;
    if (command === 8111) {
      expect(decode("IdsRequest", packet.payload!)).toMatchObject({ threadIds: ["topic"] });
      payload = encode("IdsResponse", {
        threads: options.omitMetadata
          ? {}
          : {
              topic: {
                id: "topic",
                channelId: "10",
                rootMessageId: "true-root",
                lastMessagePosition: options.end ?? 205,
                messageStartPosition: options.floor ?? 0,
                ...options.metadata,
              },
            },
        rootMessages: options.omitRoots
          ? {}
          : { topic: message("true-root", { position: 999, ...options.roots }) },
      });
    } else if (command === 8) {
      expect(decode("GetRequest", packet.payload!)).toMatchObject({ messageIds: ["true-root"] });
      payload = encode("GetResponse", {
        messages: { "true-root": message("true-root", { position: 999, ...options.fallback }) },
      });
    } else {
      expect(command).toBe(8109);
      const request = decode("RepliesRequest", packet.payload!);
      expect(request).toMatchObject({ channelId: "10", threadId: "topic" });
      const positions = request.positions as number[];
      expect(positions.length).toBeLessThanOrEqual(100);
      replyPages.push(positions);
      payload = encode("RepliesResponse", {
        channelId: "10",
        threadId: "topic",
        ...options.envelope,
        messages: Object.fromEntries(
          (options.emptyReplies ? [] : positions.toReversed()).map((p) => [
            p,
            message(p === options.rootAt ? "true-root" : `reply-${p}`, {
              position: -3,
              parentId: "true-root",
              ...options.replies,
            }),
          ]),
        ),
      });
    }
    options.abort?.abort(new Error("cancelled topic read"));
    return new Response(new Uint8Array(encodePacket({ cmd: command, payloadType: 1, payload })));
  };
  const create = () => new LarkProtocolClient({ credentials, fetcher });
  return { create, commands, replyPages, options };
}

it.each([1, 2, 7, 100, 1000])(
  "includes the true root without displacing replies across stateless limit %s pages",
  async (limit) => {
    const f = fixture();
    const messages: LarkIncomingMessage[] = [];
    const tokens = new Set<string>();
    let token: string | undefined;
    do {
      const before = f.commands.length;
      const page = await f
        .create()
        .threadHistoryPage({ chatId: "10", threadId: "topic", limit, token });
      expect(f.commands[before]).toBe(8111);
      expect(f.commands.length - before).toBeLessThanOrEqual(32);
      expect(page.messages.length).toBeLessThanOrEqual(Math.min(100, limit));
      messages.push(...page.messages);
      if (page.nextToken) {
        expect(page.nextToken.length).toBeLessThanOrEqual(4096);
        expect(tokens.has(page.nextToken)).toBe(false);
        tokens.add(page.nextToken);
      }
      token = page.nextToken ?? undefined;
    } while (token);
    expect(messages).toHaveLength(207);
    expect(new Set(messages.map((m) => m.messageId)).size).toBe(207);
    expect(messages[0]).toMatchObject({
      messageId: "true-root",
      position: 999,
      content: "true-root",
    });
    expect(messages).toContainEqual(expect.objectContaining({ messageId: "reply-0", position: 0 }));
    expect(
      messages.every(
        (m) => m.chatId === "10" && m.threadId === "topic" && m.rootId === "true-root",
      ),
    ).toBe(true);
    expect(f.replyPages.flat().sort((a, b) => a - b)).toEqual(
      Array.from({ length: 206 }, (_, i) => i),
    );
  },
);

it.each([
  { end: 0, emptyReplies: true },
  { metadata: { lastMessagePosition: undefined }, emptyReplies: true },
  { end: -1 },
  { end: 1, floor: 2 },
])("completes a root-only topic instead of dropping its root: %j", async (options) => {
  const f = fixture(options);
  const page = await f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 10 });
  expect(page.messages.map((m) => m.messageId)).toEqual(["true-root"]);
  expect(page.nextToken).toBeNull();
});

it("finishes an empty reply continuation after a limit-one root page", async () => {
  const f = fixture({ end: 0, emptyReplies: true });
  const first = await f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1 });
  expect(first.messages.map((m) => m.messageId)).toEqual(["true-root"]);
  expect(first.nextToken).toEqual(expect.any(String));
  const second = await f
    .create()
    .threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1, token: first.nextToken! });
  expect(second).toEqual({ messages: [], nextToken: null });
  expect(f.commands).toEqual([8111, 8111, 8109]);
});

it("fetches the true root by ID only when 8111 omits its body", async () => {
  const f = fixture({ end: 0, omitRoots: true });
  const first = await f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1 });
  expect(first.messages.map((m) => m.messageId)).toEqual(["true-root"]);
  expect(f.commands).toEqual([8111, 8]);
  const second = await f
    .create()
    .threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1, token: first.nextToken! });
  expect(second.messages.map((m) => m.messageId)).toEqual(["reply-0"]);
  expect(second.nextToken).toBeNull();
  expect(f.commands).toEqual([8111, 8, 8111, 8109]);
});

it.each([0, 3])("does not re-emit a metadata root found at reply position %s", async (rootAt) => {
  const f = fixture({ end: 3, rootAt });
  const ids: string[] = [];
  let token: string | undefined;
  do {
    const page = await f
      .create()
      .threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1, token });
    expect(page.messages.length).toBeLessThanOrEqual(1);
    ids.push(...page.messages.map((m) => m.messageId));
    token = page.nextToken ?? undefined;
  } while (token);
  expect(ids).toEqual([
    "true-root",
    ...[3, 2, 1, 0].filter((p) => p !== rootAt).map((p) => `reply-${p}`),
  ]);
  expect(f.replyPages.flat()).toEqual([3, 2, 1, 0]);
});

it("freezes the reply end while revalidating 8111 on every continuation", async () => {
  const f = fixture({ end: 2 });
  const first = await f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1 });
  f.options.end = 999;
  const second = await f
    .create()
    .threadHistoryPage({ chatId: "10", threadId: "topic", limit: 10, token: first.nextToken! });
  expect(second.messages.map((m) => m.messageId)).toEqual(["reply-0", "reply-1", "reply-2"]);
  expect(second.nextToken).toBeNull();
  expect(f.commands).toEqual([8111, 8111, 8109]);
  expect(f.replyPages).toEqual([[0, 1, 2]]);
});

it.each(["foreign", "", undefined])(
  "rejects changed channel ownership %s before reading a continuation",
  async (channelId) => {
    const f = fixture({ end: 2 });
    const first = await f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1 });
    f.options.metadata = { channelId };
    await expect(
      f
        .create()
        .threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1, token: first.nextToken! }),
    ).rejects.toMatchObject({ code: "LARK_THREAD_INCOMPLETE" });
    expect(f.commands).toEqual([8111, 8111]);
  },
);

it.each([
  { omitMetadata: true },
  { metadata: { id: "other" } },
  { metadata: { channelId: "foreign" } },
  { metadata: { lastMessagePosition: -2 } },
  { metadata: { messageStartPosition: -1 } },
  { roots: { id: "not-root" } },
  { roots: { chatId: "foreign" } },
  { roots: { threadId: "foreign" } },
  { omitRoots: true, fallback: { id: "not-root" } },
  { omitRoots: true, fallback: { chatId: "foreign" } },
  { emptyReplies: true },
  { envelope: { channelId: "foreign" } },
  { envelope: { threadId: "foreign" } },
  { replies: { chatId: "foreign" } },
  { replies: { threadId: "foreign" } },
  { replies: { rootId: "foreign" } },
  { replies: { threadPosition: 9999 } },
])("rejects incomplete or foreign native responses: %j", async (options) => {
  const f = fixture({ end: 2, ...options });
  await expect(
    f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 10 }),
  ).rejects.toMatchObject({ code: "LARK_THREAD_INCOMPLETE" });
});

const tokenFor = (state: unknown) => Buffer.from(JSON.stringify(state)).toString("base64url");
const cursor = {
  v: 1,
  chatId: "10",
  threadId: "topic",
  rootId: "true-root",
  floor: 0,
  end: 2,
  upper: 1,
};

it.each([
  { chatId: "foreign", token: tokenFor(cursor) },
  { threadId: "foreign", token: tokenFor(cursor) },
  { limit: 0 },
  { limit: 1.5 },
  { limit: NaN },
  { token: "" },
  { token: "!invalid" },
  { token: "x".repeat(4097) },
  { token: tokenFor({ ...cursor, v: 2 }) },
  { token: tokenFor({ ...cursor, upper: 3 }) },
  { token: tokenFor({ ...cursor, upper: -1 }) },
  { token: tokenFor({ ...cursor, end: 0x80000000 }) },
  { token: tokenFor({ ...cursor, body: "do not store message bodies" }) },
])("rejects invalid or scope-mismatched cursors before requests: %j", async (input) => {
  const f = fixture();
  await expect(
    f.create().threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1, ...input }),
  ).rejects.toMatchObject({ code: "LARK_HISTORY_CURSOR_INVALID" });
  expect(f.commands).toEqual([]);
});

it.each([true, false])(
  "honors cancellation %s before or after the native request",
  async (before) => {
    const abort = new AbortController();
    const f = fixture({ abort });
    if (before) abort.abort(new Error("cancelled topic read"));
    await expect(
      f
        .create()
        .threadHistoryPage({ chatId: "10", threadId: "topic", limit: 1, signal: abort.signal }),
    ).rejects.toThrow("cancelled topic read");
    expect(f.commands).toEqual(before ? [] : [8111]);
  },
);
