import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { OfficialLarkChannelClientAdapter } from "./lark-client-adapter.js";
import { buildLarkSubstituteRelayChatName } from "./lark-substitute-relay-chat-name.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkCardEventHandlers } from "./lark-transport-types.js";

const sdk = vi.hoisted(() => ({
  clients: [] as Record<string, unknown>[],
  websockets: [] as Record<string, unknown>[],
  dispatchers: [] as Record<string, unknown>[],
  handlers: {} as Record<string, (event: unknown) => Promise<unknown>>,
  request: vi.fn(),
  messageResourceGet: vi.fn(),
  chatCreate: vi.fn(),
  chatMembersCreate: vi.fn(),
  fileCreate: vi.fn(),
  imageCreate: vi.fn(),
}));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  withUserAccessToken: (token: string) => ({ userAccessToken: token }),
  defaultHttpInstance: { request: sdk.request },
  Domain: { Feishu: "feishu", Lark: "lark" },
  AppType: { SelfBuild: 0 },
  LoggerLevel: { info: 2 },
  Client: class {
    request = sdk.request;
    im = {
      v1: {
        chat: { create: sdk.chatCreate },
        chatMembers: { create: sdk.chatMembersCreate },
        messageResource: {
          get: sdk.messageResourceGet,
        },
        file: { create: sdk.fileCreate },
        image: { create: sdk.imageCreate },
      },
    };
    constructor(options: Record<string, unknown>) {
      sdk.clients.push(options);
    }
  },
  WSClient: class {
    constructor(options: Record<string, unknown>) {
      sdk.websockets.push(options);
    }
    async start() {}
    close() {}
  },
  EventDispatcher: class {
    constructor(options: Record<string, unknown>) {
      sdk.dispatchers.push(options);
    }
    register(handlers: typeof sdk.handlers) {
      sdk.handlers = handlers;
      return this;
    }
  },
}));
const config = { appId: "app-1", appSecret: "SECRET", domain: "feishu" } as StoredLarkChannelConfig;
beforeEach(() => {
  sdk.clients.length = sdk.websockets.length = sdk.dispatchers.length = 0;
  sdk.request
    .mockReset()
    .mockResolvedValue({ code: 0, data: { message_id: "om-1", card_id: "card-1" } });
  sdk.messageResourceGet.mockReset();
  sdk.chatCreate.mockReset().mockResolvedValue({ code: 0, data: { chat_id: "oc-created" } });
  sdk.chatMembersCreate.mockReset().mockResolvedValue({ code: 0 });
  sdk.fileCreate.mockReset().mockResolvedValue({ file_key: "fk-1" });
  sdk.imageCreate.mockReset().mockResolvedValue({ image_key: "img-bot-owned" });
});
function adapter() {
  return new OfficialLarkChannelClientAdapter({ logger: pino({ level: "silent" }) });
}
afterEach(() => vi.useRealTimers());

describe("Official adapter transport and callback wiring", () => {
  it("lists bounded group members using explicit open_id identities", async () => {
    sdk.request.mockResolvedValue({
      code: 0,
      data: { items: [{ member_id: "ou-member", name: "Member" }], has_more: false },
    });
    expect(await adapter().listChatMembers(config, "oc-group")).toEqual([
      { id: "ou-member", kind: "user", name: "Member" },
    ]);
    expect(sdk.request).toHaveBeenCalledWith(
      expect.objectContaining({
        url: "/open-apis/im/v1/chats/oc-group/members",
        params: expect.objectContaining({ member_id_type: "open_id", page_size: 100 }),
      }),
      undefined,
    );
  });

  it("delivers normalized reactions without replacing user_id with open_id", async () => {
    const onReaction = vi.fn(async () => {});
    await adapter().startEvents(config, async () => {}, { onCardAction: vi.fn(), onReaction });
    expect(sdk.handlers["im.message.reaction.created_v1"]).toBeDefined();
    await sdk.handlers["im.message.reaction.created_v1"]!({
      message_id: "om-r",
      reaction_type: { emoji_type: "DONE" },
      operator_type: "user",
      user_id: { user_id: "internal-user" },
    });
    expect(onReaction).toHaveBeenCalledWith(
      expect.objectContaining({
        appId: "app-1",
        messageId: "om-r",
        operatorId: "internal-user",
        operatorIdentity: "user_id",
      }),
    );
  });

  it.each(["image", "file"] as const)(
    "downloads a private %s using user auth only",
    async (type) => {
      const readable = { destroy: vi.fn() };
      sdk.messageResourceGet.mockResolvedValue({ getReadableStream: () => readable });
      expect(
        await adapter().downloadResourceAsUser(config, "om-private", "key", type, "user-token"),
      ).toBe(readable);
      expect(sdk.messageResourceGet).toHaveBeenCalledExactlyOnceWith(
        { path: { message_id: "om-private", file_key: "key" }, params: { type } },
        { userAccessToken: "user-token" },
      );
      expect(sdk.clients[0]?.appId).toBe(config.appId);
    },
  );

  it("does not use bot auth after a denied private resource read and sanitizes diagnostics", async () => {
    sdk.messageResourceGet.mockRejectedValue({
      response: { status: 403, data: { code: 99991679, msg: "PRIVATE Authorization TOKEN" } },
      config: { headers: { Authorization: "TOKEN" } },
    });
    const error = await adapter()
      .downloadResourceAsUser(config, "om-private", "key", "image", "TOKEN")
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 99991679, httpStatus: 403 });
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|Authorization/);
    expect(sdk.messageResourceGet).toHaveBeenCalledTimes(1);
    expect(sdk.request).not.toHaveBeenCalled();
  });

  it("bounds the user resource HTTP request to 15 seconds before the stream is returned", async () => {
    sdk.messageResourceGet.mockImplementation(async () => {
      const http = sdk.clients[0]?.httpInstance as {
        request(input: unknown): Promise<unknown>;
      };
      await http.request({
        url: "/open-apis/im/v1/messages/om-private/resources/key",
        responseType: "stream",
        timeout: 0,
      });
      return { getReadableStream: () => ({ destroy: vi.fn() }) };
    });
    await adapter().downloadResourceAsUser(config, "om-private", "key", "image", "user-token");
    expect(sdk.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        responseType: "stream",
        timeout: 15_000,
      }),
    );
  });

  it.each(["", " "])(
    "rejects an empty user token before constructing a download client",
    async (token) => {
      await expect(
        adapter().downloadResourceAsUser(config, "om-private", "key", "image", token),
      ).rejects.toThrow("user access token");
      expect(sdk.clients).toHaveLength(0);
    },
  );

  it("uploads image bytes with bot auth and returns the SDK bot-owned image key", async () => {
    const image = Buffer.from("image-bytes");
    expect(await adapter().uploadImage(config, { image })).toBe("img-bot-owned");
    expect(sdk.imageCreate).toHaveBeenCalledExactlyOnceWith({
      data: { image_type: "message", image },
    });
    expect(sdk.clients[0]?.appId).toBe(config.appId);
  });

  it("rejects a missing uploaded image key without fabricating one", async () => {
    sdk.imageCreate.mockResolvedValue({});
    await expect(adapter().uploadImage(config, { image: Buffer.from("image") })).rejects.toThrow(
      "missing image_key",
    );
  });

  it("sanitizes image upload failures", async () => {
    sdk.imageCreate.mockRejectedValue({
      response: { status: 403, data: { code: 99991679, msg: "PRIVATE TOKEN" } },
    });
    const error = await adapter()
      .uploadImage(config, { image: Buffer.from("PRIVATE") })
      .catch((failure: unknown) => failure);
    expect(error).toMatchObject({ code: 99991679 });
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN/);
  });

  it("sends and replies with rich posts while preserving the stable delivery UUID", async () => {
    const input = {
      chatId: "oc-relay",
      msgType: "post" as const,
      content: JSON.stringify({
        zh_cn: { content: [[{ tag: "img", image_key: "img-bot-owned" }]] },
      }),
      uuid: "stable-image-delivery",
    };
    await adapter().sendMessage(config, input);
    await adapter().sendMessage(config, { ...input, replyMessageId: "om-root" });
    expect(sdk.request.mock.calls.map((call) => call[0].data)).toEqual([
      { msg_type: "post", content: input.content, uuid: input.uuid, receive_id: input.chatId },
      { msg_type: "post", content: input.content, uuid: input.uuid, reply_in_thread: true },
    ]);
  });

  it.each(["bot", "user"] as const)(
    "loads full scanned cards with the same %s identity and preserves the sender name",
    async (identity) => {
      const sender = {
        id: "cli_alarm",
        id_type: "app_id",
        sender_type: "app",
        sender_name: "为中国交易与广告",
      };
      const card = {
        message_id: "om-alarm",
        chat_id: "oc-1",
        msg_type: "interactive",
        create_time: "1796734469000",
        sender,
        body: { content: JSON.stringify({ text: "请升级至最新版本客户端，以查看内容" }) },
      };
      const ordinary = {
        message_id: "om-text",
        msg_type: "text",
        body: { content: '{"text":"ordinary message"}' },
      };
      const content = JSON.stringify({
        title: "【SLA-CRITICAL】GetAccountBusinessInfo",
        elements: [{ tag: "markdown", content: "值班人 yuanchangwang.allen" }],
      });
      sdk.request
        .mockResolvedValueOnce({ code: 0, data: { items: [card, ordinary] } })
        .mockResolvedValueOnce({
          code: 0,
          data: { items: [{ message_id: "om-alarm", body: { content } }] },
        });
      const client = adapter();
      const messages =
        identity === "user"
          ? await client.listChatMessagesAsUser(config, "oc-1", {}, "user-token")
          : await client.listChatMessages(config, "oc-1");

      expect(messages).toEqual([{ ...card, body: { content } }, ordinary]);
      expect(sdk.request).toHaveBeenCalledTimes(2);
      expect(sdk.request.mock.calls[1]![0]).toMatchObject({
        method: "GET",
        url: "/open-apis/im/v1/messages/om-alarm",
        params: { card_msg_content_type: "user_card_content" },
      });
      expect(
        sdk.request.mock.calls.every(
          (call) => call[1]?.userAccessToken === (identity === "user" ? "user-token" : undefined),
        ),
      ).toBe(true);
    },
  );

  it("keeps a scanned card when its full-content read fails", async () => {
    const card = {
      message_id: "om-alarm",
      msg_type: "interactive",
      body: { content: '{"title":"original readable card"}' },
    };
    sdk.request
      .mockResolvedValueOnce({ code: 0, data: { items: [card] } })
      .mockRejectedValueOnce(new Error("permission denied"));

    expect(await adapter().listChatMessages(config, "oc-1")).toEqual([card]);
    expect(sdk.request).toHaveBeenCalledTimes(2);
  });

  it("recovers user source-message reads without changing their authorization", async () => {
    vi.useFakeTimers();
    const source = { message_id: "om-user", chat_id: "oc-1" };
    sdk.request
      .mockRejectedValueOnce(Object.assign(new Error("getaddrinfo failed"), { code: "ENOTFOUND" }))
      .mockResolvedValueOnce({ code: 0, data: { items: [source] } });
    const result = adapter()
      .getMessageAsUser(config, "om-user", "user-token")
      .catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await result).toEqual(source);
    expect(sdk.request).toHaveBeenCalledTimes(2);
    expect(sdk.request.mock.calls.every((call) => call[1]?.userAccessToken === "user-token")).toBe(
      true,
    );
    expect(sdk.request.mock.calls[1]![0]).toMatchObject({
      method: "GET",
      url: "/open-apis/im/v1/messages/om-user",
      params: { user_id_type: "open_id", with_sender_name: true },
    });
  });

  it("preserves provider reset waiting when a user source-message read is rate limited", async () => {
    vi.useFakeTimers();
    const source = { message_id: "om-user" };
    sdk.request
      .mockRejectedValueOnce({
        response: {
          data: { code: 99991400 },
          headers: { "x-ogw-ratelimit-reset": "2" },
        },
      })
      .mockResolvedValueOnce({ code: 0, data: { items: [source] } });
    const result = adapter()
      .getMessageAsUser(config, "om-user", "user-token")
      .catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(sdk.request).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(await result).toEqual(source);
    expect(sdk.request).toHaveBeenCalledTimes(2);
  });

  it("同一对用户在姓名变化期间的查找不会串用旧群名", async () => {
    sdk.request.mockResolvedValue({ code: 0, data: { items: [], has_more: false } });
    const client = adapter();
    const changedName = "替身-王旭宇-袁昌旺新名";
    await Promise.all([
      client.createSubstituteRelayChat(config, relayInput, "owner-token"),
      client.createSubstituteRelayChat(config, { ...relayInput, name: changedName }, "owner-token"),
    ]);
    expect(sdk.request.mock.calls.map((call) => call[0].params.query)).toEqual([
      relayInput.name,
      changedName,
    ]);
    expect(sdk.chatCreate.mock.calls.map((call) => call[0].data.name)).toEqual([
      relayInput.name,
      changedName,
    ]);
  });

  it("recovers a bot group listing after transient DNS failure", async () => {
    vi.useFakeTimers();
    sdk.request
      .mockRejectedValueOnce(Object.assign(new Error("getaddrinfo failed"), { code: "ENOTFOUND" }))
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ chat_id: "oc-1", name: "group" }] },
      });
    const result = adapter()
      .listBotChats(config)
      .catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await result).toEqual([{ chatId: "oc-1", groupId: "oc-1", name: "group" }]);
    expect(sdk.request).toHaveBeenCalledTimes(2);
    expect(sdk.request.mock.calls[1]![0]).toMatchObject({
      method: "GET",
      url: "/open-apis/im/v1/chats",
    });
    expect(sdk.request.mock.calls[1]![0]).not.toHaveProperty("data");
  });

  it("retries only the failed message page and keeps the same user identity", async () => {
    vi.useFakeTimers();
    sdk.request
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ message_id: "om-1" }], page_token: "next" },
      })
      .mockRejectedValueOnce(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" }))
      .mockResolvedValueOnce({ code: 0, data: { items: [{ message_id: "om-2" }] } });
    const result = adapter()
      .listChatMessagesAsUser(config, "oc-1", { pageSize: 0 }, "user-token")
      .catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    expect(await result).toEqual([{ message_id: "om-1" }, { message_id: "om-2" }]);
    expect(sdk.request).toHaveBeenCalledTimes(3);
    expect(sdk.request.mock.calls.map((call) => call[0].params.page_token)).toEqual([
      undefined,
      "next",
      "next",
    ]);
    expect(sdk.request.mock.calls.every((call) => call[1]?.userAccessToken === "user-token")).toBe(
      true,
    );
  });

  it("does not retry a message send after an uncertain connection reset", async () => {
    sdk.request.mockRejectedValue(
      Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
    );
    await expect(
      adapter().sendMessage(config, {
        chatId: "oc-1",
        msgType: "text",
        content: "private prompt",
        uuid: "stable-uuid",
      }),
    ).rejects.toMatchObject({ transportCode: "ECONNRESET" });
    expect(sdk.request).toHaveBeenCalledTimes(1);
  });

  const relayInput = {
    name: "替身-王旭宇-袁昌旺",
    authorizedUserOpenId: "ou-owner",
    peerOpenId: "ou-peer",
    botAppId: "app-1",
  };

  it("复用分页查询中双方用户均匹配的同名群，不重新创建", async () => {
    sdk.request
      .mockResolvedValueOnce({
        code: 0,
        data: {
          items: [{ chat_id: "oc-other-name", name: "袁昌旺, 王旭宇 工作群" }],
          has_more: true,
          page_token: "next",
        },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ chat_id: "oc-existing", name: relayInput.name }], has_more: false },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ member_id: "ou-owner" }], has_more: true, page_token: "members-next" },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ member_id: "ou-peer" }], has_more: false },
      })
      .mockResolvedValueOnce({ code: 0, data: { is_in_chat: false } })
      .mockResolvedValueOnce({ code: 0, data: { is_in_chat: true } });
    expect(await adapter().createSubstituteRelayChat(config, relayInput, "user-token")).toBe(
      "oc-existing",
    );
    expect(sdk.chatCreate).not.toHaveBeenCalled();
    expect(sdk.request.mock.calls[1]![0].params).toMatchObject({ page_token: "next" });
    expect(sdk.request.mock.calls[3]![0].params).toMatchObject({ page_token: "members-next" });
    expect(
      sdk.request.mock.calls.slice(0, 4).every((call) => call[1]?.userAccessToken === "user-token"),
    ).toBe(true);
    expect(sdk.request.mock.calls.slice(4).every((call) => call[1] === undefined)).toBe(true);
    expect(sdk.chatMembersCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        path: { chat_id: "oc-existing" },
        data: { id_list: ["app-1"] },
      }),
      { userAccessToken: "user-token" },
    );
  });

  it("同名群成员不匹配时创建新群，并保留指定名称与话题模式", async () => {
    sdk.request
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ chat_id: "oc-wrong-peer", name: relayInput.name }], has_more: false },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ member_id: "ou-owner" }, { member_id: "ou-other" }], has_more: false },
      });
    expect(await adapter().createSubstituteRelayChat(config, relayInput, "user-token")).toBe(
      "oc-created",
    );
    expect(sdk.chatCreate).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        data: expect.objectContaining({ name: relayInput.name, group_message_type: "thread" }),
      }),
      { userAccessToken: "user-token" },
    );
    expect(sdk.chatMembersCreate).not.toHaveBeenCalled();
  });

  it("查找群失败时不创建新群", async () => {
    sdk.request.mockResolvedValue({ code: 99991679, msg: "permission denied" });
    await expect(
      adapter().createSubstituteRelayChat(config, relayInput, "user-token"),
    ).rejects.toThrow();
    expect(sdk.chatCreate).not.toHaveBeenCalled();
  });

  it("同一对用户并发请求只查找和创建一次", async () => {
    sdk.request.mockResolvedValue({ code: 0, data: { items: [], has_more: false } });
    const client = adapter();
    const chats = await Promise.all([
      client.createSubstituteRelayChat(config, relayInput, "user-token"),
      client.createSubstituteRelayChat(config, relayInput, "user-token"),
    ]);
    expect(chats).toEqual(["oc-created", "oc-created"]);
    expect(sdk.request).toHaveBeenCalledTimes(1);
    expect(sdk.chatCreate).toHaveBeenCalledTimes(1);
  });

  it("双方角色互换的并发请求仍只查找和创建同一个替身群", async () => {
    sdk.request.mockResolvedValue({ code: 0, data: { items: [], has_more: false } });
    const client = adapter();
    const chats = await Promise.all([
      client.createSubstituteRelayChat(config, relayInput, "owner-token"),
      client.createSubstituteRelayChat(
        config,
        {
          ...relayInput,
          authorizedUserOpenId: relayInput.peerOpenId,
          peerOpenId: relayInput.authorizedUserOpenId,
        },
        "peer-token",
      ),
    ]);
    expect(chats).toEqual(["oc-created", "oc-created"]);
    expect(sdk.request).toHaveBeenCalledTimes(1);
    expect(sdk.chatCreate).toHaveBeenCalledTimes(1);
  });

  it("姓名相同但真实用户不同的并发请求不会合并", async () => {
    sdk.request.mockResolvedValue({ code: 0, data: { items: [], has_more: false } });
    const client = adapter();
    await Promise.all([
      client.createSubstituteRelayChat(config, relayInput, "owner-token"),
      client.createSubstituteRelayChat(
        config,
        { ...relayInput, peerOpenId: "ou-other" },
        "owner-token",
      ),
    ]);
    expect(sdk.chatCreate).toHaveBeenCalledTimes(2);
    expect(sdk.request).toHaveBeenCalledTimes(2);
  });
  function existingRelay(members = ["ou-owner", "ou-peer"], name = relayInput.name) {
    sdk.request
      .mockResolvedValueOnce({
        code: 0,
        data: { items: [{ chat_id: "oc-existing", name }], has_more: false },
      })
      .mockResolvedValueOnce({
        code: 0,
        data: { items: members.map((member_id) => ({ member_id })), has_more: false },
      });
  }

  it.each([
    [99991679, "用户身份", "重新授权"],
    [99991672, "机器人身份", "审批"],
  ] as const)(
    "成员读取权限失败 %s 时停止复用并保留正确身份的恢复提示",
    async (code, identity, action) => {
      if (code === 99991679) {
        sdk.request.mockResolvedValueOnce({
          code: 0,
          data: { items: [{ chat_id: "oc-existing", name: relayInput.name }], has_more: false },
        });
      } else {
        existingRelay();
      }
      sdk.request.mockRejectedValueOnce({
        response: {
          status: 400,
          data: { code, msg: "PRIVATE TOKEN [im:chat:readonly, im:chat.members:read]" },
        },
      });
      const error = await adapter()
        .createSubstituteRelayChat(config, relayInput, "user-token")
        .catch((failure: unknown) => failure);
      expect(error).toMatchObject({ code, httpStatus: 400 });
      expect(String(error)).toContain("im:chat.members:read");
      expect(String(error)).toContain(identity);
      expect(String(error)).toContain(action);
      expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|TOKEN|user-token/);
      expect(sdk.chatCreate).not.toHaveBeenCalled();
      expect(sdk.chatMembersCreate).not.toHaveBeenCalled();
      expect(sdk.request).toHaveBeenCalledTimes(code === 99991679 ? 2 : 3);
      expect(sdk.request.mock.calls.at(-1)![0].url).toBe(
        `/open-apis/im/v1/chats/oc-existing/members${code === 99991672 ? "/is_in_chat" : ""}`,
      );
      expect(sdk.request.mock.calls.at(-1)![1]?.userAccessToken).toBe(
        code === 99991679 ? "user-token" : undefined,
      );
    },
  );

  it("不向包含第三位真人的同名群转发私聊", async () => {
    existingRelay(["ou-owner", "ou-peer", "ou-other"]);
    expect(await adapter().createSubstituteRelayChat(config, relayInput, "user-token")).toBe(
      "oc-created",
    );
    expect(sdk.chatCreate).toHaveBeenCalledTimes(1);
    expect(sdk.chatMembersCreate).not.toHaveBeenCalled();
  });

  it("群名超过 64 字符时仍可找到并复用已有群", async () => {
    const name = `${"袁".repeat(65)}, 王旭宇`;
    existingRelay(undefined, name);
    sdk.request.mockResolvedValueOnce({ code: 0, data: { is_in_chat: true } });
    expect(
      await adapter().createSubstituteRelayChat(config, { ...relayInput, name }, "user-token"),
    ).toBe("oc-existing");
    expect(sdk.request.mock.calls[0]![0].params.query).toBe(name.slice(0, 64));
    expect(sdk.chatCreate).not.toHaveBeenCalled();
    expect(sdk.chatMembersCreate).not.toHaveBeenCalled();
  });

  it("长 Unicode 姓名生成的搜索参数保留完整字符并可编码", async () => {
    const name = buildLarkSubstituteRelayChatName("𠮷".repeat(32), "𠮾".repeat(32));
    sdk.request.mockImplementation(async (request: { params: { query: string } }) => {
      encodeURIComponent(request.params.query);
      return { code: 0, data: { items: [], has_more: false } };
    });
    await expect(
      adapter().createSubstituteRelayChat(config, { ...relayInput, name }, "user-token"),
    ).resolves.toBe("oc-created");
    const query = sdk.request.mock.calls[0]![0].params.query;
    expect(query).toBe(Array.from(name).slice(0, 64).join(""));
    expect(Array.from(query)).toHaveLength(64);
    expect(() => encodeURIComponent(query)).not.toThrow();
  });

  it.each(["invalid_id_list", "not_existed_id_list", "pending_approval_id_list"])(
    "机器人出现在 %s 时不把复用群当作可发送",
    async (failureList) => {
      existingRelay();
      sdk.request.mockResolvedValueOnce({ code: 0, data: { is_in_chat: false } });
      sdk.chatMembersCreate.mockResolvedValueOnce({
        code: 0,
        data: { [failureList]: [relayInput.botAppId] },
      });
      await expect(
        adapter().createSubstituteRelayChat(config, relayInput, "user-token"),
      ).rejects.toThrow();
      expect(sdk.chatCreate).not.toHaveBeenCalled();
    },
  );

  it("入群接口成功但机器人仍未在群内时保留失败，不创建替代群", async () => {
    existingRelay();
    sdk.request
      .mockResolvedValueOnce({ code: 0, data: { is_in_chat: false } })
      .mockResolvedValueOnce({ code: 0, data: { is_in_chat: false } });
    await expect(
      adapter().createSubstituteRelayChat(config, relayInput, "user-token"),
    ).rejects.toThrow();
    expect(sdk.chatCreate).not.toHaveBeenCalled();
  });

  it("binds mention search and source recovery to the same application's user token", async () => {
    const source = { message_id: "om-user", chat_id: "oc-new" };
    sdk.request.mockImplementation(async (input: { url: string }) => ({
      code: 0,
      data: { items: input.url.endsWith("/search") ? [{ id: "om-user" }] : [source] },
    }));
    const client = adapter();
    expect(
      await client.searchGroupMentionsAsUser(
        config,
        { startTime: 1000, endTime: 2000 },
        "ou-me",
        "user-token",
      ),
    ).toEqual([source]);
    expect(await client.getMessageAsUser(config, "om-user", "user-token")).toEqual(source);
    expect(sdk.request).toHaveBeenCalledTimes(3);
    expect(sdk.request.mock.calls.every((call) => call[1]?.userAccessToken === "user-token")).toBe(
      true,
    );
    expect(sdk.clients.every((options) => options.appId === config.appId)).toBe(true);
  });

  it("sanitizes source recovery failures before they reach task diagnostics", async () => {
    sdk.request.mockRejectedValue({
      response: { status: 401, data: { code: 99991672, msg: "Authorization Bearer TOKEN_VALUE" } },
      config: { headers: { Authorization: "Bearer TOKEN_VALUE" } },
    });
    let failure: unknown;
    try {
      await adapter().getMessageAsUser(config, "om-user", "user-token");
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    expect(JSON.stringify(failure)).not.toContain("TOKEN_VALUE");
    expect(String(failure)).not.toContain("TOKEN_VALUE");
  });

  it("honors descending recent-history order for both containers", async () => {
    sdk.request.mockResolvedValue({ code: 0, data: { items: [] } });
    const client = adapter();
    await client.listChatMessages(config, "chat", { pageSize: 100, sortType: "ByCreateTimeDesc" });
    await client.listThreadMessages(config, "thread", {
      pageSize: 100,
      sortType: "ByCreateTimeDesc",
    });
    expect(sdk.request.mock.calls.map((call) => call[0].params.sort_type)).toEqual([
      "ByCreateTimeDesc",
      "ByCreateTimeDesc",
    ]);
  });
  it("passes a stable UUID to message create and reply", async () => {
    const client = adapter();
    const input = {
      chatId: "chat-1",
      msgType: "text" as const,
      content: "private",
      uuid: "stable",
    };
    await client.sendMessage(config, input);
    await client.sendMessage(config, { ...input, replyMessageId: "om-root" });
    expect(sdk.request.mock.calls[0]![0]).toMatchObject({
      method: "POST",
      url: "/open-apis/im/v1/messages",
      data: { uuid: "stable", receive_id: "chat-1" },
    });
    expect(sdk.request.mock.calls[1]![0]).toMatchObject({
      url: "/open-apis/im/v1/messages/om-root/reply",
      data: { uuid: "stable", reply_in_thread: true },
    });
  });

  it("uploads a file through the SDK im.v1.file.create helper and returns file_key", async () => {
    const client = adapter();
    const fileKey = await client.uploadFile(config, {
      fileType: "opus",
      fileName: "voice.opus",
      file: Buffer.from("audio"),
    });
    expect(fileKey).toBe("fk-1");
    expect(sdk.fileCreate).toHaveBeenCalledExactlyOnceWith({
      data: { file_type: "opus", file_name: "voice.opus", file: Buffer.from("audio") },
    });
  });

  it("uses actual native CardKit content and settings endpoints with ordered sequences", async () => {
    const client = adapter();
    expect(await client.createCard(config, { schema: "2.0" })).toBe("card-1");
    await client.streamCardContent(config, "card-1", "answer", 1, "content-uuid");
    await client.finalizeCard(config, "card-1", 2, "final-uuid", "answer");
    expect(sdk.request.mock.calls.map((call) => call[0].url)).toEqual([
      "/open-apis/cardkit/v1/cards",
      "/open-apis/cardkit/v1/cards/card-1/elements/answer/content",
      "/open-apis/cardkit/v1/cards/card-1/settings",
    ]);
    expect(sdk.request.mock.calls[1]![0].data).toEqual({
      content: "answer",
      sequence: 1,
      uuid: "content-uuid",
    });
    expect(JSON.parse(sdk.request.mock.calls[2]![0].data.settings)).toMatchObject({
      config: { streaming_mode: false },
    });
  });

  it("never exposes payload or Authorization in a thrown SDK transport diagnostic", async () => {
    sdk.request.mockRejectedValue({
      response: {
        status: 500,
        data: { code: 123, msg: "private prompt Authorization Bearer SECRET" },
      },
    });
    let failure: unknown;
    try {
      await adapter().sendMessage(config, {
        chatId: "chat",
        msgType: "text",
        content: "private prompt",
        uuid: "uuid",
      });
    } catch (error) {
      failure = error;
    }
    expect(String(failure)).not.toContain("private prompt");
    expect(String(failure)).not.toContain("Authorization");
    expect(String(failure)).not.toContain("SECRET");
    expect(failure).toMatchObject({ code: 123 });
  });

  it("installs isolated loggers on all SDK constructors and binds callback to connected app", async () => {
    const client = adapter();
    const onCardAction = vi.fn(async () => ({
      toast: { type: "success" as const, content: "done" },
    }));
    await client.startEvents(config, async () => {}, {
      onCardAction,
    } satisfies LarkCardEventHandlers);
    await client.sendTextWithResult(config, "chat-1", "private");
    for (const options of [...sdk.clients, ...sdk.websockets, ...sdk.dispatchers]) {
      expect(options.logger).toMatchObject({
        error: expect.any(Function),
        debug: expect.any(Function),
      });
    }
    const raw = {
      header: { app_id: "app-1" },
      event: {
        operator: { open_id: "ou-1" },
        context: { open_chat_id: "chat-1", open_message_id: "om-1" },
        action: { value: { nonce: "nonce" }, form_value: { q0: "yes" } },
      },
    };
    expect(await sdk.handlers["card.action.trigger"]!(raw)).toMatchObject({
      toast: { type: "success" },
    });
    expect(onCardAction).toHaveBeenCalledExactlyOnceWith({
      appId: "app-1",
      userOpenId: "ou-1",
      userUnionId: null,
      chatId: "chat-1",
      messageId: "om-1",
      value: { nonce: "nonce" },
      formValue: { q0: "yes" },
    });
    await sdk.handlers["card.action.trigger"]!({ ...raw, header: { app_id: "other" } });
    expect(onCardAction).toHaveBeenCalledTimes(1);
  });

  it("downloads message resources through the SDK resource stream", async () => {
    const readable = { destroy: vi.fn() };
    sdk.messageResourceGet.mockResolvedValue({ getReadableStream: () => readable });
    const stream = await adapter().downloadResource(config, "om-1", "file-1", "file");
    expect(stream).toBe(readable);
    expect(sdk.messageResourceGet).toHaveBeenCalledWith({
      path: { message_id: "om-1", file_key: "file-1" },
      params: { type: "file" },
    });
  });

  it("normalizes SDK-flat and raw WS recall events and binds them to the receiving app", async () => {
    const onMessageDeleted = vi.fn(async () => {});
    await adapter().startEvents(config, async () => {}, {
      onCardAction: async () => ({ toast: { type: "info", content: "ok" } }),
      onMessageDeleted,
    });
    const flat = { app_id: "app-1", message_id: "om-root", chat_id: "chat", recall_time: "100" };
    await sdk.handlers["im.message.recalled_v1"]!(flat);
    await sdk.handlers["im.message.recalled_v1"]!({ header: { app_id: "app-1" }, event: flat });
    expect(onMessageDeleted).toHaveBeenCalledTimes(2);
    expect(onMessageDeleted).toHaveBeenLastCalledWith({
      appId: "app-1",
      messageId: "om-root",
      chatId: "chat",
    });
    await sdk.handlers["im.message.recalled_v1"]!({ ...flat, app_id: "other" });
    expect(onMessageDeleted).toHaveBeenCalledTimes(2);
  });
});
