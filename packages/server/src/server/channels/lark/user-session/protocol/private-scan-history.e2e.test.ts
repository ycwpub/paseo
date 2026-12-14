import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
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
const timestamp = (position: number) => 1800000000000 + position * 60000;
function wireMessageEntry(position: number) {
  return [
    position,
    {
      id: String(position),
      chatId: "10",
      chatType: 1,
      fromId: position === 99998 ? "1" : "2",
      type: 4,
      createTime: timestamp(position) / 1000,
      position,
      status: 1,
    },
  ];
}
it("locates a historical private window over real HTTP protobuf and delays reply reads", async () => {
  const commands: number[] = [];
  const positionsRead: number[][] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      const command = Number(packet.cmd);
      commands.push(command);
      let payload: Buffer;
      if (command === 64)
        payload = encode("chats.PullChatsByIdsResponse", {
          chats: { "10": { id: "10", type: 1, name: "对方", lastMessagePosition: 100000 } },
        });
      else if (command === 43) {
        const type = root.lookupType("lark.messages.PullMessagesByPositionsRequest");
        const decoded = type.toObject(type.decode(packet.payload!), { longs: String });
        const positions = decoded.positions as number[];
        positionsRead.push(positions);
        payload = encode("messages.PullMessagesByPositionsResponse", {
          messages: Object.fromEntries(positions.map(wireMessageEntry)),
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
      deviceId: "device",
      webAppId: "1",
    },
    fetcher: (_url, init) => fetch(`http://127.0.0.1:${port}/gateway`, init),
  });
  try {
    const history = await client.privateScanHistory(
      "10",
      timestamp(1000),
      timestamp(1010),
      timestamp(100000),
    );
    expect(history.messages.map((message) => message.position)).toEqual(
      Array.from({ length: 11 }, (_, index) => 1000 + index),
    );
    expect(positionsRead.length).toBeLessThan(20);
    expect(positionsRead.some((positions) => positions.includes(99998))).toBe(false);
    const count = positionsRead.length;
    expect(await history.latestOwnerReplyTime()).toBe(timestamp(99998));
    expect(await history.latestOwnerReplyTime()).toBe(timestamp(99998));
    expect(positionsRead.length - count).toBe(1);
    expect(commands.every((command) => command === 64 || command === 43)).toBe(true);
    expect(new Set(positionsRead.map((positions) => positions[0])).size).toBe(positionsRead.length);
  } finally {
    await client.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
