import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import protobuf from "protobufjs";
import { WebSocketServer } from "ws";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodeFrame, encodePacket } from "./proto.js";

const root = protobuf.parse(
  readFileSync(new URL("./lark.proto", import.meta.url), "utf8") +
    `
message cardWireFixture {
  message Content { string cardId=25; }
  message Biz { string bizId=1; string hostCardId=3; }
  message Request { repeated Biz bizId=2; int32 bizType=3; }
  message Response { map<string,Result> bizResults=2; }
  message Result { int32 errCode=1; Card card=3; }
  message Card { Content content=3; message Content { string card=1; } }
}`,
).root;
const encode = (name: string, value: Record<string, unknown>) => {
  const type = root.lookupType(`lark.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
};
const message = (id: string) => ({
  id,
  chatId: "10",
  fromId: "2",
  type: 14,
  chatType: 2,
  position: -3,
  threadPosition: Number(id),
  threadId: "root",
  rootId: "root",
  content: encode("cardWireFixture.Content", { cardId: `card-${id}` }),
});

function cardGateway(requests: string[][], card?: () => Record<string, unknown>) {
  return createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      let payload: Buffer;
      if (packet.cmd === 1109003) {
        const type = root.lookupType("lark.cardWireFixture.Request");
        const input = type.toObject(type.decode(packet.payload!)) as {
          bizType: number;
          bizId: { bizId: string; hostCardId: string }[];
        };
        expect(input.bizType).toBe(1);
        expect(input.bizId.every((biz) => biz.hostCardId === `card-${biz.bizId}`)).toBe(true);
        requests.push(input.bizId.map((biz) => biz.bizId));
        payload = encode("cardWireFixture.Response", {
          bizResults: Object.fromEntries(
            input.bizId.map(({ bizId }) => [
              bizId,
              {
                card: {
                  content: {
                    card: JSON.stringify(
                      card?.() ?? {
                        body: { elements: [{ tag: "markdown", content: "Upgrade to view" }] },
                        newBody: {
                          property: {
                            elements: [
                              { tag: "markdown", property: { content: `/ai card ${bizId}` } },
                            ],
                          },
                        },
                      },
                    ),
                  },
                },
              },
            ]),
          ),
        });
      } else if (packet.cmd === 8) {
        const type = root.lookupType("lark.messages.PullMessagesByIdsRequest");
        const ids = type.toObject(type.decode(packet.payload!), { longs: String })
          .messageIds as string[];
        payload = encode("messages.PullMessagesByIdsResponse", {
          messages: Object.fromEntries(ids.map((id) => [id, message(id)])),
        });
      } else if (packet.cmd === 43) {
        payload = encode("messages.PullMessagesByPositionsResponse", {
          messages: { "6": message("6") },
        });
      } else if (packet.cmd === 8109) {
        payload = encode("threads.PullThreadMessagesByPositionsResponse", {
          channelId: "10",
          threadId: "root",
          messages: { "7": message("7") },
        });
      } else if (packet.cmd === 12001) {
        payload = encode("improto.PullPacketsBySidsResponse", {
          packets: {
            "sid-card": {
              cmd: 6,
              payload: encode("messages.PushMessagesRequest", { messages: { "2": message("2") } }),
            },
          },
        });
      } else {
        response.writeHead(400).end();
        return;
      }
      response.writeHead(200).end(encodePacket({ cmd: packet.cmd, payloadType: 1, payload }));
    });
  });
}

it("hydrates native card bodies through HTTP history and all three WS delivery forms", async () => {
  const requests: string[][] = [];
  const server = cardGateway(requests);
  const ws = new WebSocketServer({ server });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const client = new LarkProtocolClient({
    credentials: {
      region: "feishu",
      userId: "1",
      cookies: { session: "loopback" },
      savedAt: 1,
      appKey: "key",
      csrfToken: "csrf",
      deviceId: "d",
      webAppId: "1",
    },
    fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}`, init),
  });
  vi.spyOn(client as unknown as { buildWsUrl(): Promise<string> }, "buildWsUrl").mockResolvedValue(
    `ws://127.0.0.1:${port}`,
  );
  const received: { id: string; content: string }[] = [];
  try {
    client.start({
      onStatus: () => {},
      onMessage: (m) => {
        received.push({ id: m.messageId, content: m.content });
      },
    });
    await vi.waitFor(() => expect(ws.clients.size).toBe(1));
    for (const packet of [
      {
        cmd: 6,
        payload: encode("messages.PushMessagesRequest", { messages: { "1": message("1") } }),
      },
      { cmd: 6000, sid: "sid-card" },
      {
        cmd: 134,
        payload: encode("messages.PushBatchCopyMessages", {
          messageIds: ["3", "4"],
          lastMessage: message("4"),
        }),
      },
    ]) {
      ws.clients.forEach((peer) => peer.send(encodeFrame({ ...packet, payloadType: 1 })));
    }
    await vi.waitFor(() => expect(received).toHaveLength(4));
    expect(received.toSorted((a, b) => a.id.localeCompare(b.id))).toEqual(
      ["1", "2", "3", "4"].map((id) => ({ id, content: `/ai card ${id}` })),
    );
    expect((await client.messagesByIds(["5"]))[0]?.content).toBe("/ai card 5");
    expect((await client.history("10", 6, 1))[0]?.content).toBe("/ai card 6");
    expect((await client.threadHistory("10", "root", 7, 1))[0]?.content).toBe("/ai card 7");
    expect(requests.flat().toSorted()).toEqual(["1", "2", "3", "4", "5", "6", "7"]);
    expect((await client.historyAfter("10", 5, 1))[0]?.content).toBe("/ai card 6");
    expect((await client.threadHistoryAfter("10", "root", 6, 1))[0]?.content).toBe("/ai card 7");
  } finally {
    client.stop();
    ws.clients.forEach((peer) => peer.terminate());
    await new Promise<void>((resolve) => ws.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);

it("waits for the final streaming card without blocking text or requiring another WS push", async () => {
  let streaming = true;
  const requests: string[][] = [];
  const server = cardGateway(requests, () => ({
    config: { streamingMode: streaming },
    newBody: {
      property: {
        elements: [
          { tag: "markdown", property: { content: streaming ? "..." : "@Owner final question" } },
        ],
      },
    },
  }));
  const ws = new WebSocketServer({ server });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const client = new LarkProtocolClient({
    credentials: {
      region: "feishu",
      userId: "1",
      cookies: { session: "loopback" },
      savedAt: 1,
      appKey: "key",
      csrfToken: "csrf",
      deviceId: "d",
      webAppId: "1",
    },
    fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}`, init),
  });
  vi.spyOn(client as unknown as { buildWsUrl(): Promise<string> }, "buildWsUrl").mockResolvedValue(
    `ws://127.0.0.1:${port}`,
  );
  const received: string[] = [];
  try {
    client.start({
      onStatus: () => {},
      onMessage: (m) => {
        received.push(m.content);
      },
    });
    await vi.waitFor(() => expect(ws.clients.size).toBe(1));
    const payload = encode("messages.PushMessagesRequest", {
      messages: {
        "1": message("1"),
        "2": {
          id: "2",
          chatId: "10",
          fromId: "2",
          type: 4,
          chatType: 2,
          content: encode("messages.TextContent", { text: "unrelated text" }),
        },
      },
    });
    ws.clients.forEach((peer) => peer.send(encodeFrame({ cmd: 6, payloadType: 1, payload })));
    await vi.waitFor(() => expect(received).toContain("unrelated text"));
    expect(received).toEqual(["unrelated text"]);
    streaming = false;
    await vi.waitFor(() => expect(received).toEqual(["unrelated text", "@Owner final question"]), {
      timeout: 6000,
    });
    expect(requests.length).toBeGreaterThan(1);
  } finally {
    client.stop();
    ws.clients.forEach((peer) => peer.terminate());
    await new Promise<void>((resolve) => ws.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);
