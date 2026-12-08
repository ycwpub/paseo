import { beforeEach, describe, expect, it, vi } from "vitest";
import pino from "pino";
import { OfficialLarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import type { LarkCardEventHandlers } from "./lark-transport-types.js";

const sdk = vi.hoisted(() => ({
  clients: [] as Record<string, unknown>[],
  websockets: [] as Record<string, unknown>[],
  dispatchers: [] as Record<string, unknown>[],
  handlers: {} as Record<string, (event: unknown) => Promise<unknown>>,
  request: vi.fn(),
  fileCreate: vi.fn(),
}));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  defaultHttpInstance: { request: sdk.request },
  Domain: { Feishu: "feishu", Lark: "lark" },
  AppType: { SelfBuild: 0 },
  LoggerLevel: { info: 2 },
  Client: class {
    request = sdk.request;
    im = { v1: { file: { create: sdk.fileCreate } } };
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
  sdk.fileCreate.mockReset().mockResolvedValue({ file_key: "fk-1" });
});
function adapter() {
  return new OfficialLarkChannelClientAdapter({ logger: pino({ level: "silent" }) });
}

describe("Official adapter transport and callback wiring", () => {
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
