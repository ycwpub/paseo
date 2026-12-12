import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
function encode(name: string, value: object) {
  const type = root.lookupType(`lark.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
}
function fixture(reply: (command: number, request: Buffer) => Buffer) {
  return new LarkProtocolClient({
    credentials: {
      region: "feishu",
      cookies: { session: "fixture" },
      savedAt: 0,
      deviceId: "device",
      appKey: "key",
      userId: "1",
      csrfToken: "csrf",
      webAppId: "1",
    },
    fetcher: (async (_url, init) => {
      const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
      return new Response(
        encodePacket({
          payloadType: 1,
          cmd: packet.cmd,
          payload: reply(Number(packet.cmd), packet.payload!),
        }),
        { status: 200 },
      );
    }) as typeof fetch,
  });
}
it("reads later feed pages instead of silently limiting the directory to 100 chats", async () => {
  const requests: Array<{ cursor: number; pullType: number; type: number; count: number }> = [];
  const client = fixture((cmd, request) => {
    if (cmd === 1000) {
      const value = root
        .lookupType("lark.feed.PullFeedCardsRequest")
        .decode(request) as unknown as {
        cursor: number;
        pullType: number;
        type: number;
        count: number;
      };
      const cursor = Number(value.cursor ?? 0);
      requests.push({ cursor, pullType: value.pullType, type: value.type, count: value.count });
      return encode(
        "feed.PullFeedCardsResponse",
        // Feishu returns the first page again for pullType=1, even with a cursor.
        value.pullType === 2 && cursor === 123
          ? {
              cards: [{ id: "200", type: 1, updateTime: 1700000000 }],
              nextCursor: 0,
            }
          : {
              cards: Array.from({ length: 100 }, (_, i) => ({
                id: String(i + 10),
                type: 1,
                updateTime: 1700000000,
              })),
              nextCursor: 123,
            },
      );
    }
    const value = root
      .lookupType("lark.chats.PullChatsByIdsRequest")
      .decode(request) as unknown as { chatIds: string[] };
    return encode("chats.PullChatsByIdsResponse", {
      chats: Object.fromEntries(value.chatIds.map((id) => [id, { id, name: `群${id}`, type: 2 }])),
    });
  });
  const chats = await client.listChats();
  expect(requests).toEqual([
    { cursor: 0, pullType: 1, type: 1, count: 100 },
    { cursor: 123, pullType: 2, type: 1, count: 100 },
  ]);
  expect(chats).toHaveLength(101);
  expect(chats.find((c) => c.id === "200")?.updateTime).toBe(1700000000000);
});
it("resolves an unnamed private chat from its counterpart, never the current user's name", async () => {
  const client = fixture((cmd) => {
    if (cmd === 1000)
      return encode("feed.PullFeedCardsResponse", {
        cards: [{ id: "10", type: 1, updateTime: 1700000000 }],
      });
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: { "10": { id: "10", type: 1, lastMessagePosition: 2 } },
      });
    if (cmd === 43)
      return encode("messages.PullMessagesByPositionsResponse", {
        messages: {
          "11": { id: "11", chatId: "10", fromId: "2", position: 1 },
          "12": { id: "12", chatId: "10", fromId: "1", position: 2 },
        },
      });
    return encode("chatters.PullChattersByIdsResponse", {
      chatters: {
        "1": { id: "1", name: "本人" },
        "2": { id: "2", name: "张弛" },
      },
    });
  });
  expect(await client.listChats()).toMatchObject([{ id: "10", name: "张弛" }]);
});
it("rejects a repeated feed cursor instead of claiming the list is complete", async () => {
  const client = fixture((cmd) =>
    cmd === 1000
      ? encode("feed.PullFeedCardsResponse", {
          cards: [{ id: "10", type: 1, updateTime: 1700000000 }],
          nextCursor: 123,
        })
      : encode("chats.PullChatsByIdsResponse", { chats: { "10": { id: "10", type: 2 } } }),
  );
  await expect(client.listChats()).rejects.toThrow(/分页/);
});

it("filters activity before fetching chat details and deduplicates overlapping feed pages", async () => {
  const details: string[][] = [];
  const client = fixture((cmd, request) => {
    if (cmd === 1000) {
      const value = root
        .lookupType("lark.feed.PullFeedCardsRequest")
        .decode(request) as unknown as { cursor: number };
      return encode(
        "feed.PullFeedCardsResponse",
        Number(value.cursor ?? 0)
          ? {
              cards: [
                { id: "10", type: 1, updateTime: 1700000000 },
                { id: "20", type: 1, updateTime: 1600000000 },
              ],
            }
          : { cards: [{ id: "10", type: 1, updateTime: 1700000000 }], nextCursor: 12 },
      );
    }
    const value = root
      .lookupType("lark.chats.PullChatsByIdsRequest")
      .decode(request) as unknown as { chatIds: string[] };
    details.push(value.chatIds);
    return encode("chats.PullChatsByIdsResponse", {
      chats: { "10": { id: "10", name: "群", type: 2 } },
    });
  });
  const result = await client.listChats({
    startTime: new Date(1700000000000).toISOString(),
    endTime: new Date(1700000000000).toISOString(),
  });
  expect(details).toEqual([["10"]]);
  expect(result).toHaveLength(1);
});
it("keeps an unnamed private chat when counterpart lookup fails instead of hiding the ID", async () => {
  const client = fixture((cmd) => {
    if (cmd === 1000)
      return encode("feed.PullFeedCardsResponse", { cards: [{ id: "10", type: 1 }] });
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: { "10": { id: "10", type: 1, lastMessagePosition: 1 } },
      });
    throw new Error("lookup failed");
  });
  expect(await client.listChats()).toMatchObject([{ id: "10", name: "" }]);
});
it("rejects missing chat details rather than returning an incomplete directory", async () => {
  const client = fixture((cmd) =>
    encode(
      cmd === 1000 ? "feed.PullFeedCardsResponse" : "chats.PullChatsByIdsResponse",
      cmd === 1000 ? { cards: [{ id: "10", type: 1 }] } : { chats: {} },
    ),
  );
  await expect(client.listChats()).rejects.toThrow(/详情未读取成功/);
});
