import { describe, expect, it, vi } from "vitest";
import { searchLarkUserMentions } from "./lark-user-mention-search.js";

describe("user mention search", () => {
  it("searches across unknown groups with the explicit user ID and loads bodies", async () => {
    const request = vi.fn(async (input: { url: string; params?: unknown }) =>
      input.url.endsWith("/search")
        ? { code: 0, data: { items: [{ id: "om_1", meta_data: { chat_id: "oc_new" } }] } }
        : { code: 0, data: { items: [{ message_id: "om_1", chat_id: "oc_new" }] } },
    );
    expect(
      await searchLarkUserMentions(request, { startTime: 1000, endTime: 2000 }, "ou_me"),
    ).toEqual([{ message_id: "om_1", chat_id: "oc_new" }]);
    expect(request.mock.calls[0]?.[0]).toMatchObject({
      method: "POST",
      url: "/open-apis/im/v1/messages/search",
      data: {
        query: "",
        filter: {
          chat_type: "group",
          at_chatter_ids: ["ou_me"],
          time_range: { start_time: "1970-01-01T00:16:40Z", end_time: "1970-01-01T00:33:20Z" },
        },
      },
    });
    expect(request.mock.calls[1]?.[0]).toMatchObject({
      method: "GET",
      url: "/open-apis/im/v1/messages/om_1",
      params: { user_id_type: "open_id", with_sender_name: true },
    });
  });

  it("deduplicates pages and fails rather than losing a page on cursor loops", async () => {
    const request = vi.fn(async () => ({
      code: 0,
      data: {
        items: [{ id: "om_1" }],
        page_token: "again",
        has_more: true,
      },
    }));
    await expect(
      searchLarkUserMentions(request, { startTime: 1, endTime: 2 }, "ou_me"),
    ).rejects.toThrow("page token");
  });

  it("does not report success when any message body is unavailable", async () => {
    const request = vi.fn(async (input: { url: string }) =>
      input.url.endsWith("/search")
        ? { code: 0, data: { items: [{ id: "om_1" }] } }
        : { code: 99991672, msg: "missing scope" },
    );
    await expect(
      searchLarkUserMentions(request, { startTime: 1, endTime: 2 }, "ou_me"),
    ).rejects.toThrow();
  });
});
