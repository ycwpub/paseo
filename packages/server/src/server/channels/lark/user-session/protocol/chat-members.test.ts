import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

// Independent fixture from Lark147 pb_server.desc, improto.Command44.
const schema = protobuf.parse(
  `syntax="proto3"; message Request {string chat_id=1;bool need_chatters=2;int64 cursor=3;string offset=4;int32 limit=5;int64 order_cursor=6;bool allow_chatter_degrade=7;} message Chatter {string id=1;} message Response {map<string,Chatter> chatters=1;int64 next_cursor=5;string next_offset=9;int64 next_order_cursor=11;bool chatter_pack_degraded=13;}`,
  { keepCase: true },
).root;
function fixture(reply: (cursor: string) => object) {
  return new LarkProtocolClient({
    credentials: {
      region: "feishu",
      cookies: { session: "test" },
      savedAt: 0,
      deviceId: "d",
      appKey: "key",
      userId: "1",
      csrfToken: "csrf",
      webAppId: "1",
    },
    fetcher: (async (_url, input) => {
      const packet = decodePacket(Buffer.from(input!.body as Uint8Array));
      expect(packet.cmd).toBe(44);
      const requestType = schema.lookupType("Request");
      const request = requestType.toObject(requestType.decode(packet.payload!), {
        longs: String,
        defaults: true,
      });
      expect(request).toMatchObject({
        chat_id: "7400000000000000001",
        need_chatters: true,
        allow_chatter_degrade: false,
        limit: 100,
      });
      const responseType = schema.lookupType("Response");
      return new Response(
        encodePacket({
          cmd: 44,
          payload: Buffer.from(
            responseType.encode(responseType.fromObject(reply(request.cursor))).finish(),
          ),
        }),
      );
    }) as typeof fetch,
  });
}
it("reads every personal membership page without losing 19-digit IDs", async () => {
  const client = fixture((cursor) =>
    cursor === "0"
      ? {
          chatters: { "7400000000000000002": { id: "7400000000000000002" } },
          next_cursor: "9000000000000000001",
        }
      : { chatters: { "7400000000000000003": { id: "7400000000000000003" } } },
  );
  expect(await client.listChatMembers("7400000000000000001")).toEqual({
    memberIds: ["7400000000000000002", "7400000000000000003"],
    memberCount: 2,
    complete: true,
  });
});
it.each(["degraded", "stuck"])("rejects incomplete membership: %s", async (kind) => {
  const client = fixture(() => ({
    chatters: { "1": { id: "1" } },
    next_cursor: "2",
    chatter_pack_degraded: kind === "degraded",
  }));
  await expect(client.listChatMembers("7400000000000000001")).rejects.toMatchObject({
    code: "LARK_MEMBERS_INCOMPLETE",
  });
});
