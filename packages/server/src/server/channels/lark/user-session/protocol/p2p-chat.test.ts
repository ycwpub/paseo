import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
const encode = (name: string, value: object) => {
  const type = root.lookupType(`lark.chats.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
};

function fixture(responder: (chatterIds: string[]) => Buffer) {
  const fetcher = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
    expect(packet.cmd).toBe(50);
    const requestType = root.lookupType("lark.chats.PutP2PChatsRequest");
    const request = requestType.toObject(requestType.decode(packet.payload!));
    return new Response(encodePacket({ cmd: 50, payload: responder(request.chatterIds) }));
  });
  const client = new LarkProtocolClient({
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
    fetcher: fetcher as unknown as typeof fetch,
  });
  return { client, fetcher };
}

it("opens a P2P chat by numeric user ID, including the current account", async () => {
  const seen: string[][] = [];
  const { client } = fixture((chatterIds) => {
    seen.push(chatterIds);
    return encode("PutP2PChatsResponse", {
      chats: {
        "6709277967958147336": {
          id: "6709277967958147336",
          type: 1,
          memberCount: 1,
          chatMode: 1,
        },
      },
    });
  });
  expect(await client.createP2PChat("6709267287976706308")).toMatchObject({
    id: "6709277967958147336",
    type: 1,
    memberCount: 1,
  });
  expect(seen).toEqual([["6709267287976706308"]]);
});

it("rejects invalid user IDs without calling the gateway and rejects empty chats", async () => {
  const { client, fetcher } = fixture(() => encode("PutP2PChatsResponse", { chats: {} }));
  await expect(client.createP2PChat("ou_application_open_id")).rejects.toMatchObject({
    code: "LARK_P2P_CHAT",
  });
  expect(fetcher).not.toHaveBeenCalled();
  await expect(client.createP2PChat("42")).rejects.toMatchObject({ code: "LARK_P2P_CHAT" });
  expect(fetcher).toHaveBeenCalledTimes(1);
});
