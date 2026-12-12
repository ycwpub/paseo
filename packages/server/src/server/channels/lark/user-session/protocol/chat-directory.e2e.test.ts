import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
import { LarkUserIdentityService } from "../service.js";
import { LarkUserStore } from "../store.js";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
function encode(name: string, value: object) {
  const type = root.lookupType(`lark.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
}
function decode(name: string, payload: Buffer) {
  const type = root.lookupType(`lark.${name}`);
  return type.toObject(type.decode(payload), { longs: Number });
}

it("reads a complete directory through service and real HTTP protobuf without modifying private state", async () => {
  let failure: "none" | "repeated" | "missing" = "none";
  const feeds: Array<{ cursor: number; pullType: number }> = [];
  const details: string[][] = [];
  const commands: number[] = [];
  const firstCards = Array.from({ length: 100 }, (_, index) => ({
    id: String(index + 10),
    type: 1,
    updateTime: index === 99 ? 0 : 1700000000,
  }));
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      const command = Number(packet.cmd);
      commands.push(command);
      let payload: Buffer;
      if (command === 1000) {
        const value = decode("feed.PullFeedCardsRequest", packet.payload!);
        const cursor = Number(value.cursor ?? 0);
        const pullType = Number(value.pullType);
        feeds.push({ cursor, pullType });
        const laterPage = cursor === 123 && pullType === 2 && failure !== "repeated";
        payload = encode(
          "feed.PullFeedCardsResponse",
          laterPage
            ? {
                cards: [
                  { id: "10", type: 1, updateTime: 1700000000 },
                  { id: "200", type: 1, updateTime: 1700000100 },
                ],
                nextCursor: 0,
              }
            : {
                cards: firstCards,
                nextCursor: 123,
              },
        );
      } else if (command === 64) {
        const ids = decode("chats.PullChatsByIdsRequest", packet.payload!).chatIds as string[];
        details.push(ids);
        const chats: Record<string, object> = {};
        for (const id of ids) {
          if (failure === "missing" && id === "200") continue;
          chats[id] =
            id === "200"
              ? { id, type: 1, lastMessagePosition: 2 }
              : { id, name: `群${id}`, type: 2, memberCount: 3 };
        }
        payload = encode("chats.PullChatsByIdsResponse", {
          chats,
        });
      } else if (command === 43) {
        payload = encode("messages.PullMessagesByPositionsResponse", {
          messages: {
            "1": { id: "1", chatId: "200", fromId: "2", position: 1 },
            "2": { id: "2", chatId: "200", fromId: "1", position: 2 },
          },
        });
      } else if (command === 46) {
        payload = encode("chatters.PullChattersByIdsResponse", {
          chatters: { "2": { id: "2", name: "对方" } },
        });
      } else {
        response.writeHead(400).end();
        return;
      }
      response
        .writeHead(200, { "content-type": "application/x-protobuf" })
        .end(encodePacket({ cmd: packet.cmd, payloadType: 1, payload }));
    });
  });
  const home = await mkdtemp(path.join(os.tmpdir(), "paseo-chat-directory-e2e-"));
  const run = vi.fn(async () => ({ agentId: "unused", text: "unused" }));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const service = new LarkUserIdentityService(home, {
    run,
    createClient: (credentials) => {
      const client = new LarkProtocolClient({
        credentials,
        fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}/gateway`, init),
      });
      // Directory management needs a registered connection, but no WS push or backfill.
      vi.spyOn(client, "start").mockImplementation(() => undefined);
      return client;
    },
  });
  try {
    await service.initialize();
    const account = await service.store.connect({
      account: { userId: "1", name: "本人" },
      credentials: {
        region: "feishu",
        userId: "1",
        cookies: { session: "loopback-secret" },
        savedAt: 1,
        appKey: "key",
        csrfToken: "csrf",
        deviceId: "d",
        webAppId: "1",
      },
    });
    await service.start();
    await service.store.setStatus(account.id, account.version, "connected");
    const before = await readFile(service.store.filePath, "utf8");
    const result = await service.manage("full", { op: "chats", accountId: account.id });
    expect(result.error).toBeNull();
    expect(result.chatQuery).toMatchObject({ complete: true, missingTimeCount: 0 });
    expect(result.chats).toHaveLength(101);
    expect(result.chats?.[0]).toMatchObject({
      id: "200",
      name: "对方",
      nameResolved: true,
      type: "private",
    });
    expect(feeds).toEqual([
      { cursor: 0, pullType: 1 },
      { cursor: 123, pullType: 2 },
    ]);
    expect(details.map((ids) => ids.length)).toEqual([50, 50, 1]);

    const background = await service.manage("background", {
      op: "chats",
      accountId: account.id,
      background: true,
    });
    expect(background.chatQuery).toMatchObject({ complete: false, progress: { stage: "feed" } });
    expect(background.chats).toBeUndefined();
    let completed = background;
    for (let attempt = 0; attempt < 100 && !completed.chatQuery?.complete; attempt++) {
      await new Promise<void>((resolve) => setTimeout(resolve, 5));
      completed = await service.manage("poll", {
        op: "chats",
        accountId: account.id,
        background: true,
        queryId: background.chatQuery!.queryId,
      });
    }
    expect(completed.error).toBeNull();
    expect(completed.chatQuery).toMatchObject({ complete: true, progress: { stage: "complete" } });
    expect(completed.chats).toEqual(result.chats);

    details.length = 0;
    const range = await service.manage("range", {
      op: "chats",
      accountId: account.id,
      startTime: new Date(1700000100000).toISOString(),
      endTime: new Date(1700000100000).toISOString(),
    });
    expect(range.error).toBeNull();
    expect(range.chats?.map((chat) => chat.id)).toEqual(["200"]);
    expect(range.chatQuery).toMatchObject({ complete: true, missingTimeCount: 1 });
    expect(details).toEqual([["109", "200"]]);

    failure = "repeated";
    const repeated = await service.manage("repeated", { op: "chats", accountId: account.id });
    expect(repeated.error).toBe("个人会话列表分页失败，请重试；本次未返回完整列表。");
    expect(repeated.chats).toBeUndefined();
    expect(repeated.chatQuery).toBeUndefined();
    failure = "missing";
    const missing = await service.manage("missing", { op: "chats", accountId: account.id });
    expect(missing.error).toBe("部分个人会话详情未读取成功，请重试；本次未返回完整列表。");
    expect(missing.chats).toBeUndefined();
    expect(missing.chatQuery).toBeUndefined();

    expect(commands.every((command) => [1000, 64, 43, 46].includes(command))).toBe(true);
    expect(run).not.toHaveBeenCalled();
    expect(JSON.stringify(result)).not.toContain("loopback-secret");
    expect(await readFile(service.store.filePath, "utf8")).toBe(before);
    expect((await stat(service.store.filePath)).mode & 0o777).toBe(0o600);
    const reopened = new LarkUserStore(home);
    await reopened.initialize();
    expect(reopened.credentials(account.id)?.cookies.session).toBe("loopback-secret");
    expect(reopened.snapshot().modes).toEqual([]);
    expect(reopened.tasks()).toEqual([]);
  } finally {
    await service.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(home, { recursive: true, force: true });
  }
});
