import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

// Independent schema from Lark 147.0.7727.149 pb_server.desc, command 5922.
const root = protobuf.parse(
  `syntax = "proto2";
message Request { repeated int64 chat_id_list = 1; }
message Response {
  message Entry { optional int64 key = 1; optional string value = 2; }
  repeated Entry chat_open_id_info = 1;
}`,
  { keepCase: true },
).root;
const sourceId = "7663111815336873258";

function clientFor(entries: Array<{ key: string; value: string }>, status = 0) {
  const commands: number[] = [];
  const client = new LarkProtocolClient({
    credentials: {
      region: "feishu",
      userId: "10",
      cookies: { session: "test" },
      savedAt: 1,
      deviceId: "d",
      appKey: "key",
      csrfToken: "csrf",
      webAppId: "1",
    },
    fetcher: async (_url, init) => {
      const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
      commands.push(packet.cmd!);
      const request = root.lookupType("Request");
      expect(request.toObject(request.decode(packet.payload!), { longs: String })).toEqual({
        chat_id_list: [sourceId],
      });
      const response = root.lookupType("Response");
      return new Response(
        new Uint8Array(
          encodePacket({
            cmd: 5922,
            status,
            payload: Buffer.from(
              response
                .encode(
                  response.fromObject({
                    chat_open_id_info: entries,
                  }),
                )
                .finish(),
            ),
          }),
        ),
      );
    },
  });
  return { client, commands };
}

it("resolves the exact 19-digit group ID through the dedicated gateway command", async () => {
  const h = clientFor([
    { key: "7663111815336873259", value: "oc_other" },
    { key: sourceId, value: "oc_source" },
  ]);
  expect(await h.client.resolveChatOpenId(sourceId)).toBe("oc_source");
  expect(h.commands).toEqual([5922]);
});

it.each(
  [
    [],
    [{ key: "7663111815336873259", value: "oc_other" }],
    [{ key: sourceId, value: "invalid" }],
    [
      { key: sourceId, value: "oc_one" },
      { key: sourceId, value: "oc_two" },
    ],
  ].map((entries) => [entries] as const),
)("rejects a missing, invalid or ambiguous exact mapping (%j)", async (entries) => {
  const h = clientFor(entries);
  await expect(h.client.resolveChatOpenId(sourceId)).rejects.toThrow("原群");
});

it("preserves gateway failures instead of reporting a permissions guess", async () => {
  const h = clientFor([], 1);
  await expect(h.client.resolveChatOpenId(sourceId)).rejects.toThrow("status 1");
});
