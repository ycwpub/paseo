import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it } from "vitest";
import { LarkProtocolClient } from "./client.js";
import { decodePacket, encodePacket } from "./proto.js";

const root = protobuf.parse(readFileSync(new URL("./lark.proto", import.meta.url), "utf8"), {
  keepCase: true,
}).root;
const encode = (name: string, value: object) => {
  const type = root.lookupType(`lark.usearch.${name}`);
  return Buffer.from(type.encode(type.fromObject(value)).finish());
};
interface SearchRequest {
  header: {
    search_session: string;
    query: string;
    page_size: number;
    pagination_token?: string;
    search_context: { entity_items: { type: number }[] };
  };
}
function fixture(reply: (value: SearchRequest) => object) {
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
      expect(packet.cmd).toBe(11021);
      const value = root
        .lookupType("lark.usearch.UniversalSearchRequest")
        .toObject(root.lookupType("lark.usearch.UniversalSearchRequest").decode(packet.payload!));
      return new Response(
        encodePacket({ cmd: packet.cmd, payload: encode("UniversalSearchResponse", reply(value)) }),
      ) as unknown as SearchRequest;
    }) as typeof fetch,
  });
}

it("searches contacts directly and reads every page with name, email and exact numeric IDs", async () => {
  const headers: SearchRequest["header"][] = [];
  const client = fixture(({ header }) => {
    headers.push(header);
    if (!header.pagination_token)
      return {
        header: { has_more: true, pagination_token: "next" },
        results: [
          {
            id: "7400000000000000001",
            type: 1,
            title_highlighted: "<b>张</b>同学",
            result_meta: { user_meta: { mail_address: "zhang@example.com" } },
          },
          { id: "7400000000000000002", type: 2, title_highlighted: "机器人" },
          { id: "ou_bot", type: 1, title_highlighted: "无效命名空间" },
        ],
      };
    return {
      header: { has_more: false },
      results: [
        {
          id: "7400000000000000001",
          type: 1,
          title_highlighted: "张同学",
          result_meta: { user_meta: { mail_address: "zhang@example.com" } },
        },
        {
          id: "7400000000000000003",
          type: 1,
          title_highlighted: "张同学",
          result_meta: { user_meta: { enterprise_mail_address: "other@example.com" } },
        },
      ],
    };
  });
  expect(await client.searchUsers(" 张 ")).toEqual([
    { id: "7400000000000000001", name: "张同学", email: "zhang@example.com" },
    { id: "7400000000000000003", name: "张同学", email: "other@example.com" },
  ]);
  expect(headers).toHaveLength(2);
  expect(headers[0]).toMatchObject({
    query: "张",
    page_size: 50,
    search_context: { entity_items: [{ type: 1 }] },
  });
  expect(headers[1].search_session).toBe(headers[0].search_session);
  expect(headers[1].pagination_token).toBe("next");
});
it.each([
  { header: { error_code: 4, error_message: "secret" } },
  { header: { has_more: true } },
  {},
  { header: {}, failed_entity_infos: [{}] },
])("rejects failed or incomplete contact search: %j", async (response) => {
  const client = fixture(() => response);
  await expect(client.searchUsers("张")).rejects.toThrow();
});
it("rejects repeated pagination tokens and broad queries rather than silently truncating", async () => {
  let calls = 0;
  const client = fixture(() => {
    calls++;
    return { header: { has_more: true, pagination_token: "same" } };
  });
  await expect(client.searchUsers("张")).rejects.toThrow();
  expect(calls).toBe(2);
  let pages = 0;
  const broad = fixture(() => ({ header: { has_more: true, pagination_token: String(++pages) } }));
  await expect(broad.searchUsers("李")).rejects.toThrow();
  expect(pages).toBeLessThanOrEqual(10);
});
