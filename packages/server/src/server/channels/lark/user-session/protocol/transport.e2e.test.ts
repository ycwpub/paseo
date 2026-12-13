import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import protobuf from "protobufjs";
import { WebSocketServer } from "ws";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodeFrame, decodePacket, encodeFrame, encodePacket } from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8")).root;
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
  cookies: { session: "loopback-only" },
  savedAt: 1,
  appKey: "key",
  csrfToken: "csrf",
  deviceId: "d",
  webAppId: "1",
};
const message = (position: number) => ({
  id: String(position),
  chatId: "10",
  fromId: "2",
  type: 4,
  chatType: 1,
  status: 1,
  fromType: 1,
  position,
  createTime: 1800000000 + position,
  content: encode("messages.TextContent", { text: `/ai question ${position}` }),
});
const messageEntry = (value: ReturnType<typeof message>) => [value.position, value];

it.each(["history", "recentHistory", "threadHistory"] as const)(
  "aborts a real pending HTTP request during %s",
  async (method) => {
    let reached!: () => void;
    const pendingRequest = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const commands: number[] = [];
    const server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk) => chunks.push(chunk));
      request.on("end", () => {
        const packet = decodePacket(Buffer.concat(chunks));
        commands.push(packet.cmd!);
        if (method === "recentHistory" && packet.cmd === 64) {
          response.end(
            encodePacket({
              cmd: 64,
              payloadType: 1,
              payload: encode("chats.PullChatsByIdsResponse", {
                chats: { "10": { id: "10", type: 1, lastMessagePosition: 10 } },
              }),
            }),
          );
        } else reached();
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const client = new LarkProtocolClient({
      credentials,
      fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}/gateway`, init),
    });
    const controller = new AbortController();
    try {
      const reads = {
        history: () => client.history("10", 10, 10, controller.signal),
        recentHistory: () => client.recentHistory("10", 1800000000000, controller.signal),
        threadHistory: () =>
          client.threadHistory("10", "thread", Number.MAX_SAFE_INTEGER, 10, controller.signal),
      };
      const pending = reads[method]();
      const assertion = expect(pending).rejects.toThrow("user cancelled");
      await pendingRequest;
      controller.abort(new Error("user cancelled"));
      await assertion;
      expect(commands).toEqual(
        { history: [43], recentHistory: [64, 43], threadHistory: [8111] }[method],
      );
    } finally {
      controller.abort();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  },
);

it("uses real HTTP protobuf pages and WS acknowledgements, preserves chronological order and stable delivery IDs", async () => {
  const pages: number[][] = [],
    sends: Array<{ cid?: string; header?: string; payload: Record<string, unknown> }> = [];
  let emptyPage = false;
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      let payload: Buffer;
      switch (packet.cmd) {
        case 1000:
          payload = encode("feed.PullFeedCardsResponse", {
            cards: [{ id: "10", type: 1, updateTime: 1800000205 }],
          });
          break;
        case 64:
          payload = encode("chats.PullChatsByIdsResponse", {
            chats: { "10": { id: "10", type: 1, lastMessagePosition: 205 } },
          });
          break;
        case 43: {
          const positions = decode("messages.PullMessagesByPositionsRequest", packet.payload!)
            .positions as number[];
          pages.push(positions);
          const entries = positions.toReversed().map(message);
          payload = encode("messages.PullMessagesByPositionsResponse", {
            messages: emptyPage ? {} : Object.fromEntries(entries.map(messageEntry)),
          });
          break;
        }
        case 5:
          sends.push({
            cid: packet.cid,
            header: request.headers["x-request-id"] as string,
            payload: decode("messages.PutMessageRequest", packet.payload!),
          });
          payload = encode("messages.PutMessageResponse", { message: { id: "999" } });
          break;
        default:
          response.writeHead(400).end();
          return;
      }
      response
        .writeHead(200, { "content-type": "application/x-protobuf" })
        .end(encodePacket({ cmd: packet.cmd, payloadType: 1, payload }));
    });
  });
  const ws = new WebSocketServer({ server });
  const acks: string[] = [];
  ws.on("connection", (peer) => {
    peer.on("message", (raw) => {
      const packet = decodeFrame(Buffer.from(raw as Buffer)).packet;
      if (packet?.sid) acks.push(packet.sid);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const client = new LarkProtocolClient({
    credentials,
    fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}/gateway`, init),
  });
  // Substitute only the WS URL; all transport, protobuf and acknowledgement code is real.
  vi.spyOn(client as unknown as { buildWsUrl(): Promise<string> }, "buildWsUrl").mockResolvedValue(
    `ws://127.0.0.1:${port}`,
  );
  const received: Array<{ id: string; backfill?: boolean }> = [];
  const statuses: string[] = [];
  try {
    client.start({
      onStatus: (s) => statuses.push(s.state),
      onMessage: (m, meta) => {
        received.push({ id: m.messageId, backfill: meta?.backfill });
        return true;
      },
    });
    await vi.waitFor(() => expect(statuses).toContain("connected"));
    expect(await client.syncRecent(1800000000000)).toBe(205);
    expect(pages.map((p) => [p[0], p.at(-1)])).toEqual([
      [106, 205],
      [6, 105],
      [1, 5],
    ]);
    expect(received.map((m) => +m.id)).toEqual(Array.from({ length: 205 }, (_, i) => i + 1));
    expect(received.every((m) => m.backfill)).toBe(true);
    ws.clients.forEach((peer) =>
      peer.send(
        encodeFrame({
          cmd: 6,
          payloadType: 1,
          sid: "push-1",
          payload: encode("messages.PushMessagesRequest", { messages: { "206": message(206) } }),
        }),
      ),
    );
    await vi.waitFor(() => expect(received.at(-1)?.id).toBe("206"));
    await vi.waitFor(() => expect(acks).toEqual(["push-1"]));
    const input = {
      chatId: "10",
      text: "reviewed answer",
      requestId: "1234567",
      rootId: "205",
      quote: true,
    };
    expect(await client.sendText(input)).toEqual({ messageId: "999" });
    expect(await client.sendText(input)).toEqual({ messageId: "999" });
    expect(sends).toHaveLength(2);
    expect(sends[0]).toEqual(sends[1]);
    expect(sends[0]).toMatchObject({
      cid: "1234567",
      header: "1234567",
      payload: {
        cid: "1234567",
        chatId: "10",
        rootId: "205",
        content: { richText: { innerText: "reviewed answer" } },
      },
    });
    emptyPage = true;
    await expect(client.syncRecent(1800000000000)).rejects.toMatchObject({
      code: "LARK_BACKFILL_GAP",
    });
    expect(received).toHaveLength(206);
    client.stop();
    await vi.waitFor(() => expect(ws.clients.size).toBe(0));
  } finally {
    client.stop();
    ws.clients.forEach((peer) => peer.terminate());
    await new Promise<void>((resolve) => ws.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}, 15000);
