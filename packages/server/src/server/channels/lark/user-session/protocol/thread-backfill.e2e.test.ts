import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodeMessage, decodePacket, encodePacket } from "./proto.js";
import { LarkThreadBackfill } from "./thread-backfill.js";

// Wire fields verified against the installed Lark pb_server.desc. Keep the fixture
// independent of the implementation's thread schema to catch field-number errors.
const root = protobuf.parse(
  readFileSync(new URL("./lark.proto", import.meta.url), "utf8") +
    `
  message threadFixture {
    message Thread { string id=1; string channelId=2; int64 updateTime=6; string rootMessageId=7; int32 lastMessagePosition=9; int32 messageStartPosition=13; }
    message IdsRequest { repeated string threadIds=1; int32 lastMessageCount=2; }
    message IdsResponse { map<string,Thread> threads=1; }
    message PositionsRequest { string threadId=1; repeated int32 positions=2; string channelId=9; }
    message PositionsResponse { map<int32,entities.Message> messages=1; string channelId=2; string threadId=7; }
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
  cookies: { session: "loopback" },
  savedAt: 1,
  appKey: "key",
  csrfToken: "csrf",
  deviceId: "d",
  webAppId: "1",
};

const mainEntry = (position: number) => [
  position,
  {
    id: `root-${position}`,
    threadId: `root-${position}`,
    chatId: "10",
    chatType: 2,
    fromId: "2",
    type: 4,
    position,
    createTime: 1700000000 + position,
    content: encode("messages.TextContent", { text: "old root" }),
  },
];
const replyEntry = (position: number) => [
  position,
  {
    id: `reply-${position}`,
    chatId: "10",
    threadId: "root-1",
    rootId: "root-1",
    parentId: "root-1",
    chatType: 2,
    fromId: "2",
    type: 4,
    position: -3,
    createTime: 1800000000 + position,
    content: encode("messages.TextContent", { text: `/ai reply ${position}` }),
  },
];

it("starts selected-topic context at its own latest message position", async () => {
  const client = new LarkProtocolClient({ credentials });
  const gateway = client as unknown as {
    gatewayRequest(command: number, payload: Buffer): Promise<Buffer>;
  };
  const request = vi.spyOn(gateway, "gatewayRequest").mockImplementation(async (command) => {
    expect(command).toBe(8111);
    return encode("threadFixture.IdsResponse", {
      threads: { "1": { id: "1", channelId: "10", lastMessagePosition: 4 } },
    });
  });
  const history = vi.spyOn(LarkThreadBackfill.prototype, "history").mockResolvedValue([]);
  try {
    await client.threadHistory("10", "1", Number.MAX_SAFE_INTEGER, 10);
    expect(request).toHaveBeenCalledTimes(1);
    expect(history).toHaveBeenCalledWith("10", "1", 4, 10, undefined);
  } finally {
    request.mockRestore();
    history.mockRestore();
  }
});

it("reads shared-task group history with topic backfill without dispatching runtime observers", async () => {
  const client = new LarkProtocolClient({ credentials });
  const chat = {
    id: "10",
    name: "group",
    type: 2,
    chatMode: 0,
    userCount: 2,
    memberCount: 2,
    avatarUrl: "",
    lastMessagePosition: 100,
    lastThreadPosition: 1,
  };
  const lookup = vi
    .spyOn(client, "lookup")
    .mockResolvedValue({ chats: new Map([["10", chat]]), chatters: new Map() });
  const collect = vi.spyOn(LarkThreadBackfill.prototype, "collect").mockResolvedValue([]);
  try {
    expect(await client.recentHistory("10", 1800000000000)).toEqual([]);
    expect(lookup).toHaveBeenCalledWith(["10"], [], undefined);
    expect(collect).toHaveBeenCalledWith(chat, 1800000000000, undefined);
  } finally {
    lookup.mockRestore();
    collect.mockRestore();
  }
});

it("uses a reply's thread position for realtime context while retaining its raw main position", () => {
  const reply = decodeMessage(
    { id: "reply", position: -3, threadPosition: 12, threadId: "root", chatId: "10" },
    false,
  );
  expect(reply.position).toBe(12);
  expect(reply.raw).toMatchObject({ position: -3, threadPosition: 12 });
  expect(decodeMessage({ id: "root", position: 205, threadPosition: 0 }, false).position).toBe(205);
});

it("discovers topic-group roots through their independent positions and keeps reply zero", async () => {
  const pages: number[][] = [];
  const backfill = new LarkThreadBackfill(
    async (command, payload) => {
      if (command === 8108) {
        const positions = decode("threads.PullThreadsByPositionsRequest", payload)
          .positions as number[];
        pages.push(positions);
        return encode("threadFixture.IdsResponse", {
          threads: Object.fromEntries(
            positions.map((position) => [
              String(position),
              {
                id: `topic-${position}`,
                channelId: "10",
                updateTime: position === 2 ? 1800000000 : 1700000000,
                lastMessagePosition: 0,
              },
            ]),
          ),
        });
      }
      if (command === 8111) {
        const ids = decode("threadFixture.IdsRequest", payload).threadIds as string[];
        return encode("threadFixture.IdsResponse", {
          threads: ids.includes("topic-2")
            ? {
                "topic-2": {
                  id: "topic-2",
                  rootMessageId: "topic-2",
                  channelId: "10",
                  updateTime: 1800000000,
                  lastMessagePosition: 0,
                },
              }
            : {},
        });
      }
      expect(command).toBe(8109);
      expect(decode("threadFixture.PositionsRequest", payload)).toMatchObject({
        positions: [0],
        threadId: "topic-2",
        channelId: "10",
      });
      return encode("threadFixture.PositionsResponse", {
        channelId: "10",
        threadId: "topic-2",
        messages: {
          "0": {
            id: "reply-zero",
            position: -3,
            type: 4,
            createTime: 1800000000,
            content: encode("messages.TextContent", { text: "/ai first reply" }),
          },
        },
      });
    },
    () => {
      throw Error("unexpected gap");
    },
  );
  const chat = {
    id: "10",
    type: 2,
    chatMode: 2,
    lastMessagePosition: 0,
    lastThreadPosition: 205,
    threadStartPosition: 2,
    name: "topic group",
    userCount: 2,
    memberCount: 2,
    avatarUrl: "",
  };
  expect(await backfill.collect(chat, 1800000000000)).toMatchObject([
    { messageId: "reply-zero", position: 0, chatId: "10", threadId: "topic-2", rootId: "topic-2" },
  ]);
  expect(pages.map((p) => [p[0], p.at(-1)])).toEqual([
    [106, 205],
    [6, 105],
    [2, 5],
  ]);
  await backfill.collect(chat, 1800000000000);
  expect(pages).toHaveLength(4);
});

it("discovers an old root outside the latest 100 main messages, pages replies and retries gaps without duplicate admission", async () => {
  const since = 1800000000000;
  const mainPages: number[][] = [],
    replyPages: number[][] = [];
  let failReply = false,
    latest = 205;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      let payload: Buffer;
      if (packet.cmd === 1000) {
        // A reply does not need to update the main-chat feed timestamp.
        payload = encode("feed.PullFeedCardsResponse", {
          cards: [{ id: "10", type: 1, updateTime: 1700000000 }],
        });
      } else if (packet.cmd === 64) {
        payload = encode("chats.PullChatsByIdsResponse", {
          chats: { "10": { id: "10", type: 2, chatMode: 1, lastMessagePosition: 205 } },
        });
      } else if (packet.cmd === 43) {
        const positions = decode("messages.PullMessagesByPositionsRequest", packet.payload!)
          .positions as number[];
        mainPages.push(positions);
        payload = encode("messages.PullMessagesByPositionsResponse", {
          messages: Object.fromEntries(positions.map(mainEntry)),
        });
      } else if (packet.cmd === 8111) {
        const ids = decode("threadFixture.IdsRequest", packet.payload!).threadIds as string[];
        payload = encode("threadFixture.IdsResponse", {
          threads: ids.includes("root-1")
            ? {
                "root-1": {
                  id: "root-1",
                  channelId: "10",
                  rootMessageId: "root-1",
                  updateTime: 1800000000 + latest,
                  lastMessagePosition: latest,
                },
              }
            : {},
        });
      } else if (packet.cmd === 8109) {
        const input = decode("threadFixture.PositionsRequest", packet.payload!);
        expect(input.threadId).toBe("root-1");
        expect(input.channelId).toBe("10");
        const positions = input.positions as number[];
        replyPages.push(positions);
        payload = encode("threadFixture.PositionsResponse", {
          channelId: "10",
          threadId: "root-1",
          messages: failReply ? {} : Object.fromEntries(positions.toReversed().map(replyEntry)),
        });
      } else {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(200).end(encodePacket({ cmd: packet.cmd, payloadType: 1, payload }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new LarkProtocolClient({
    credentials,
    fetcher: (_url, init) =>
      fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, init),
  });
  vi.spyOn(client as unknown as { runLoop(): Promise<void> }, "runLoop").mockResolvedValue();
  const received: Array<{
    id: string;
    chatId: string;
    rootId: string;
    threadId: string;
    backfill?: boolean;
  }> = [];
  const admitted = new Set<string>();
  client.start({
    onStatus: () => {},
    onMessage: (message, meta) => {
      if (admitted.has(message.messageId)) return false;
      admitted.add(message.messageId);
      received.push({
        id: message.messageId,
        chatId: message.chatId,
        rootId: message.rootId,
        threadId: message.threadId,
        backfill: meta?.backfill,
      });
      return true;
    },
  });
  try {
    expect(await client.syncRecent(since)).toBe(206);
    expect(mainPages.map((p) => [p[0], p.at(-1)])).toEqual([
      [106, 205],
      [6, 105],
      [1, 5],
    ]);
    expect(replyPages.map((p) => [p[0], p.at(-1)])).toEqual([
      [106, 205],
      [6, 105],
      [0, 5],
    ]);
    expect(received.map((m) => m.id)).toEqual(Array.from({ length: 206 }, (_, i) => `reply-${i}`));
    expect(
      received.every(
        (m) => m.chatId === "10" && m.rootId === "root-1" && m.threadId === "root-1" && m.backfill,
      ),
    ).toBe(true);
    const initialMainPages = mainPages.length;
    expect(await client.syncRecent(since)).toBe(0);
    // The initial full root index is reused; subsequent scans only overlap the latest main page.
    expect(mainPages.length - initialMainPages).toBe(1);
    latest = 206;
    failReply = true;
    await expect(client.syncRecent(since)).rejects.toMatchObject({ code: "LARK_BACKFILL_GAP" });
    expect(received).toHaveLength(206);
    failReply = false;
    expect(await client.syncRecent(since)).toBe(1);
    expect(received.at(-1)?.id).toBe("reply-206");
  } finally {
    client.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);
