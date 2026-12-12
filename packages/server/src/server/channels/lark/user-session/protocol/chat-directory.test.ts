import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

it("group-only search reads every feed page without waiting for private history or names", async () => {
  const commands: number[] = [];
  const stages: string[] = [];
  const client = fixture((cmd, request) => {
    commands.push(cmd);
    if (cmd === 1000) {
      const value = root
        .lookupType("lark.feed.PullFeedCardsRequest")
        .decode(request) as unknown as { cursor: number };
      return encode(
        "feed.PullFeedCardsResponse",
        Number(value.cursor ?? 0)
          ? { cards: [{ id: "200", type: 1, updateTime: 1600000000 }] }
          : {
              cards: [
                { id: "10", type: 1 },
                { id: "20", type: 1 },
              ],
              nextCursor: 123,
            },
      );
    }
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: {
          "10": { id: "10", type: 1, lastMessagePosition: 10 },
          "20": { id: "20", type: 2, name: "新群" },
          "200": { id: "200", type: 2, name: "较早的群" },
        },
      });
    throw new Error("slow private metadata must not be requested");
  });
  expect(
    await client.listChats({ groupsOnly: true }, { onProgress: (p) => stages.push(p.stage) }),
  ).toMatchObject([
    { id: "200", name: "较早的群" },
    { id: "20", name: "新群" },
  ]);
  expect(commands).toEqual([1000, 1000, 64]);
  expect(stages).not.toContain("names");
  expect(stages.at(-1)).toBe("complete");
});

it("group-only directory failures still reject rather than returning incomplete groups", async () => {
  const client = fixture((cmd) =>
    encode(
      cmd === 1000 ? "feed.PullFeedCardsResponse" : "chats.PullChatsByIdsResponse",
      cmd === 1000 ? { cards: [{ id: "10", type: 1 }] } : { chats: {} },
    ),
  );
  await expect(client.listChats({ groupsOnly: true })).rejects.toThrow(/详情未读取成功/);
});

it("a stalled private history consumes the full-directory budget but never delays group search", async () => {
  vi.useFakeTimers();
  const make = () =>
    fixture((cmd, _request, signal) => {
      if (cmd === 1000)
        return encode("feed.PullFeedCardsResponse", {
          cards: [
            { id: "10", type: 1 },
            { id: "20", type: 1 },
          ],
        });
      if (cmd === 64)
        return encode("chats.PullChatsByIdsResponse", {
          chats: {
            "10": { id: "10", type: 1, lastMessagePosition: 1 },
            "20": { id: "20", type: 2, name: "目标群" },
          },
        });
      return new Promise<never>((_, reject) =>
        signal?.addEventListener("abort", () => reject(signal.reason), { once: true }),
      );
    });
  let fullFinished = false,
    groupFinished = false;
  const full = make()
    .listChats()
    .then((value) => {
      fullFinished = true;
      return value;
    });
  const groups = make()
    .listChats({ groupsOnly: true })
    .then((value) => {
      groupFinished = true;
      return value;
    });
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(groupFinished).toBe(true);
    expect(fullFinished).toBe(false);
    expect(await groups).toMatchObject([{ id: "20", name: "目标群" }]);
    await vi.advanceTimersByTimeAsync(10_001);
    expect(fullFinished).toBe(true);
    expect(await full).toHaveLength(2);
  } finally {
    await vi.advanceTimersByTimeAsync(10_001);
    await Promise.allSettled([full, groups]);
    vi.useRealTimers();
  }
});

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
function encode(name: string, value: object) {
  const type = root.lookupType(`lark.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
}
function fixture(
  reply: (
    command: number,
    request: Buffer,
    signal?: AbortSignal | null,
  ) => Buffer | Promise<Buffer>,
) {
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
          payload: await reply(Number(packet.cmd), packet.payload!, init?.signal),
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
  expect(await client.listChats()).toMatchObject([{ id: "10", name: "张弛", counterpartId: "2" }]);
});
it("identifies named private counterparts without changing their display name", async () => {
  const client = fixture((cmd) => {
    if (cmd === 1000)
      return encode("feed.PullFeedCardsResponse", { cards: [{ id: "10", type: 1 }] });
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: { "10": { id: "10", type: 1, name: "张同学", lastMessagePosition: 1 } },
      });
    if (cmd === 43)
      return encode("messages.PullMessagesByPositionsResponse", {
        messages: { "11": { id: "11", chatId: "10", fromId: "2", position: 1 } },
      });
    return encode("chatters.PullChattersByIdsResponse", {
      chatters: { "2": { id: "2", name: "张同学" } },
    });
  });
  expect(await client.listChats()).toMatchObject([
    { id: "10", name: "张同学", counterpartId: "2" },
  ]);
});
it("numeric user lookup propagates transport failures instead of silently returning no matches", async () => {
  const client = fixture(() => {
    throw new Error("contact transport failed");
  });
  await expect(client.resolveUsers(["2"])).rejects.toThrow("contact transport failed");
});
it("numeric user lookup excludes unrelated users returned by the gateway", async () => {
  const client = fixture(() =>
    encode("chatters.PullChattersByIdsResponse", {
      chatters: { "2": { id: "2", name: "张同学" }, "3": { id: "3", name: "另一用户" } },
    }),
  );
  expect(await client.resolveUsers(["2"])).toMatchObject([{ id: "2", name: "张同学" }]);
});
it("batches private counterpart names instead of making one contact request per chat", async () => {
  const contactBatches: string[][] = [];
  const client = fixture((cmd, request) => {
    if (cmd === 1000)
      return encode("feed.PullFeedCardsResponse", {
        cards: ["10", "20", "30"].map((id) => ({ id, type: 1 })),
      });
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: Object.fromEntries(
          ["10", "20", "30"].map((id) => [id, { id, type: 1, lastMessagePosition: 1 }]),
        ),
      });
    if (cmd === 43) {
      const value = root
        .lookupType("lark.messages.PullMessagesByPositionsRequest")
        .decode(request) as unknown as { chatId: string };
      return encode("messages.PullMessagesByPositionsResponse", {
        messages: {
          [value.chatId]: { id: value.chatId, chatId: value.chatId, fromId: "2", position: 1 },
        },
      });
    }
    const value = root
      .lookupType("lark.chatters.PullChattersByIdsRequest")
      .decode(request) as unknown as { chatterIds: string[] };
    contactBatches.push(value.chatterIds);
    return encode("chatters.PullChattersByIdsResponse", {
      chatters: { "2": { id: "2", name: "同事" } },
    });
  });
  expect((await client.listChats()).map((chat) => chat.name)).toEqual(["同事", "同事", "同事"]);
  expect(contactBatches).toEqual([["2"]]);
  await client.listChats();
  expect(contactBatches).toEqual([["2"]]);
});
it("identifies private peers from card metadata without requesting card resources", async () => {
  const commands: number[] = [];
  const client = fixture((cmd) => {
    commands.push(cmd);
    if (cmd === 1000)
      return encode("feed.PullFeedCardsResponse", { cards: [{ id: "10", type: 1 }] });
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: { "10": { id: "10", type: 1, lastMessagePosition: 1 } },
      });
    if (cmd === 43)
      return encode("messages.PullMessagesByPositionsResponse", {
        messages: { "11": { id: "11", chatId: "10", fromId: "2", type: 14, position: 1 } },
      });
    if (cmd === 46)
      return encode("chatters.PullChattersByIdsResponse", {
        chatters: { "2": { id: "2", name: "同事" } },
      });
    throw new Error("card resources must not be read for a name");
  });
  expect(await client.listChats()).toMatchObject([{ id: "10", name: "同事" }]);
  expect(commands).toEqual([1000, 64, 43, 46]);
});
it("finishes the full directory when optional private metadata exceeds its global budget", async () => {
  vi.useFakeTimers();
  let release!: (value: Buffer) => void;
  let finished = false;
  const client = fixture((cmd, _request, signal) => {
    if (cmd === 1000)
      return encode("feed.PullFeedCardsResponse", { cards: [{ id: "10", type: 1 }] });
    if (cmd === 64)
      return encode("chats.PullChatsByIdsResponse", {
        chats: { "10": { id: "10", type: 1, lastMessagePosition: 1 } },
      });
    return new Promise<Buffer>((resolve, reject) => {
      release = resolve;
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
    });
  });
  const result = client.listChats().then((chats) => {
    finished = true;
    return chats;
  });
  try {
    await vi.advanceTimersByTimeAsync(10_001);
    expect(finished).toBe(true);
    expect(await result).toMatchObject([{ id: "10", name: "" }]);
  } finally {
    release(encode("messages.PullMessagesByPositionsResponse", {}));
    await result;
    vi.useRealTimers();
  }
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
