import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { readPersonalTaskHistory } from "../../lark-task-identity-adapter.js";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

// Independent wire schema: field numbers verified against Lark 147 pb_server.desc.
// Go omits a proto3 int32 when its value is zero, including the first reply cursor.
const root = protobuf.parse(`syntax = "proto3";
  message Thread { string id=1; string channelId=2; string rootMessageId=7; int32 lastMessagePosition=9; }
  message IdsRequest { repeated string threadIds=1; int32 lastMessageCount=2; }
  message IdsResponse { map<string,Thread> threads=1; }
  message PositionsRequest { string threadId=1; repeated int32 positions=2; string channelId=9; }
  message Message { string id=1; int32 type=2; string fromId=3; int64 createTime=4; bytes content=5; int32 status=6; string rootId=8; string parentId=9; string chatId=10; int32 position=13; int32 chatType=46; }
  message Text { string text=1; }
  message PositionsResponse { map<int32,Message> messages=1; string channelId=2; string threadId=7; }
`).root;
function encode(name: string, value: Record<string, unknown>): Buffer {
  const type = root.lookupType(name);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
}
function decode(name: string, payload: Buffer): Record<string, unknown> {
  const type = root.lookupType(name);
  return type.toObject(type.decode(payload), { longs: String, defaults: true });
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

async function withGateway(
  threads: Record<string, unknown>,
  verify: (client: LarkProtocolClient, commands: number[]) => Promise<void>,
): Promise<void> {
  const commands: number[] = [];
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const packet = decodePacket(Buffer.concat(chunks));
      commands.push(packet.cmd!);
      let payload: Buffer;
      if (packet.cmd === 8111) {
        expect(decode("IdsRequest", packet.payload!)).toEqual({
          threadIds: ["100"],
          lastMessageCount: 0,
        });
        payload = encode("IdsResponse", { threads });
      } else if (packet.cmd === 8109) {
        expect(decode("PositionsRequest", packet.payload!)).toEqual({
          threadId: "100",
          channelId: "10",
          positions: [0],
        });
        payload = encode("PositionsResponse", {
          channelId: "10",
          threadId: "100",
          messages: {
            "0": {
              id: "101",
              type: 4,
              fromId: "2",
              createTime: 1800000000,
              content: encode("Text", { text: "第一条话题回复" }),
              status: 1,
              chatId: "10",
              rootId: "100",
              parentId: "100",
              position: -3,
              chatType: 2,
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
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const client = new LarkProtocolClient({
    credentials,
    fetcher: (_url, init) =>
      fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, init),
  });
  try {
    await verify(client, commands);
  } finally {
    await client.stop();
    await promisify(server.close.bind(server))();
  }
}

it.each([undefined, 0])("reads first-reply context when the wire cursor is %s", async (cursor) => {
  const thread = {
    id: "100",
    channelId: "10",
    rootMessageId: "100",
    ...(cursor === undefined ? {} : { lastMessagePosition: cursor }),
  };
  await withGateway({ "100": thread }, async (client, commands) => {
    const events = await readPersonalTaskHistory(
      client,
      "10",
      { start: new Date(1800000000000), end: new Date(1800000001000) },
      { threadId: "100", limit: 10 },
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      messageId: "101",
      chatId: "10",
      threadId: "100",
      parentMessageId: "100",
      text: "第一条话题回复",
      rawMessage: { position: 0 },
    });
    expect(commands).toEqual([8111, 8109]);
  });
});

it.each([{}, { "200": { id: "200", channelId: "10" } }, { "100": { id: "100", channelId: "20" } }])(
  "still rejects absent or wrong-chat thread details: %j",
  async (threads) => {
    await withGateway(threads, async (client, commands) => {
      await expect(
        client.threadHistory("10", "100", Number.MAX_SAFE_INTEGER, 10),
      ).rejects.toMatchObject({
        code: "LARK_THREAD_INCOMPLETE",
        message: "话题详情未读取成功，请重试。",
      });
      expect(commands).toEqual([8111]);
    });
  },
);

it.each([0, 1])(
  "autonomous topic cursor %s verifies ownership before reading replies",
  async (cursor) => {
    await withGateway(
      { "100": { id: "100", channelId: "20", lastMessagePosition: 2 } },
      async (client, commands) => {
        await expect(
          client.threadHistory("10", "100", cursor, 10, undefined, true),
        ).rejects.toMatchObject({ code: "LARK_THREAD_INCOMPLETE" });
        expect(commands).toEqual([8111]);
      },
    );
  },
);
