import { readFileSync } from "node:fs";
import protobuf from "protobufjs";
import { expect, it, vi } from "vitest";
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
function fixture(reply: (value: SearchRequest) => object, stall = false, chatReply?: Buffer) {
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
      if (stall)
        return new Promise((_, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), {
            once: true,
          });
        });
      const packet = decodePacket(Buffer.from(init!.body as Uint8Array));
      if (chatReply !== undefined) {
        expect(packet.cmd).toBe(64);
        expect(
          root
            .lookupType("lark.chats.PullChatsByIdsRequest")
            .toObject(root.lookupType("lark.chats.PullChatsByIdsRequest").decode(packet.payload!)),
        ).toEqual({ chatIds: ["101"] });
        return new Response(encodePacket({ cmd: 64, payload: chatReply }));
      }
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

it("searches groups directly with complete pagination and keeps distinct groups with the same name", async () => {
  const headers: SearchRequest["header"][] = [];
  const client = fixture(({ header }) => {
    headers.push(header);
    return {
      header: { has_more: !header.pagination_token, pagination_token: "next" },
      results: header.pagination_token
        ? [{ id: "102", type: 3, title_highlighted: "袁的群" }]
        : [
            { id: "101", type: 3, title_highlighted: "<b>袁</b>的群" },
            { id: "103", type: 1, title_highlighted: "袁" },
            { id: "104", type: 2, title_highlighted: "袁的机器人" },
            { id: "oc_group", type: 3, title_highlighted: "袁的群" },
          ],
    };
  });
  expect(await client.searchGroups(" 袁 ")).toEqual({
    chats: [
      { id: "101", name: "袁的群", type: "group", memberCount: 0, nameResolved: true },
      { id: "102", name: "袁的群", type: "group", memberCount: 0, nameResolved: true },
    ],
    complete: true,
  });
  expect(headers[0]).toMatchObject({
    query: "袁",
    search_context: { entity_items: [{ type: 3 }] },
  });
  expect(headers[1].search_session).toBe(headers[0].search_session);
});
it("finds the robot matrix group using the GROUP_CHAT search entity and excludes bots", async () => {
  const client = fixture(({ header }) => {
    expect(header).toMatchObject({
      query: "袁昌旺的机器人矩阵",
      search_context: { entity_items: [{ type: 3 }] },
    });
    return {
      header: { has_more: false },
      results: [
        {
          id: "7663111815336873258",
          type: 3,
          title_highlighted: "<h>袁昌旺的机器人矩阵</h>",
        },
        { id: "7400000000000000002", type: 2, title_highlighted: "袁昌旺的机器人" },
        { id: "7400000000000000001", type: 1, title_highlighted: "袁昌旺" },
      ],
    };
  });
  expect(await client.searchGroups(" 袁昌旺的机器人矩阵 ")).toEqual({
    chats: [
      {
        id: "7663111815336873258",
        name: "袁昌旺的机器人矩阵",
        type: "group",
        memberCount: 0,
        nameResolved: true,
      },
    ],
    complete: true,
  });
});
it("returns a bounded partial group result instead of stalling on broad matches", async () => {
  let calls = 0;
  const client = fixture(() => {
    calls++;
    return {
      header: { has_more: true, pagination_token: `page-${calls}` },
      results: [{ id: String(100 + calls), type: 3, title_highlighted: `群${calls}` }],
    };
  });
  expect(await client.searchGroups("袁")).toEqual({
    chats: [
      { id: "101", name: "群1", type: "group", memberCount: 0, nameResolved: true },
      { id: "102", name: "群2", type: "group", memberCount: 0, nameResolved: true },
    ],
    complete: false,
  });
  expect(calls).toBe(2);
});
it.each([
  { header: { error_code: 4 } },
  { header: { has_more: true } },
  {},
  { header: {}, partial_failure_entities: [{}] },
])("rejects failed or incomplete group searches: %j", async (response) => {
  await expect(fixture(() => response).searchGroups("袁")).rejects.toThrow();
});
it("rejects stalled group and contact searches within a shared fifteen second budget", async () => {
  vi.useFakeTimers();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException("Timeout", "TimeoutError")), ms);
    return controller.signal;
  });
  try {
    for (const method of ["searchGroups", "searchUsers"] as const) {
      const client = fixture(() => ({}), true);
      const pending = expect(client[method]("袁")).rejects.toMatchObject({
        code: "LARK_DIRECTORY_TIMEOUT",
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await pending;
    }
  } finally {
    timeout.mockRestore();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});
it("numeric group lookup reads only the requested group and rejects empty gateway responses", async () => {
  const type = root.lookupType("lark.chats.PullChatsByIdsResponse");
  const payload = Buffer.from(
    type
      .encode(
        type.fromObject({
          chats: {
            "101": { id: "101", name: "测试群", type: 2, memberCount: 3 },
            "102": { id: "102", name: "其他群", type: 2 },
          },
        }),
      )
      .finish(),
  );
  expect(await fixture(() => ({}), false, payload).searchGroups("101")).toEqual({
    chats: [{ id: "101", name: "测试群", type: "group", memberCount: 3, nameResolved: true }],
    complete: true,
  });
  await expect(
    fixture(() => ({}), false, Buffer.alloc(0)).searchGroups("101"),
  ).rejects.toMatchObject({ code: "LARK_GROUP_LOOKUP" });
});
