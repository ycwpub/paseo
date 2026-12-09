import pino from "pino";
import { expect, test, vi } from "vitest";
import { OfficialLarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import { buildLarkEventHistoryPrompt } from "./lark-event-history-prompt.js";
import {
  LarkHistoryAuthorizationError,
  type LarkHistoryTransport,
} from "./lark-invocation-history.js";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";

const sdk = vi.hoisted(() => ({ request: vi.fn() }));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  defaultHttpInstance: { request: sdk.request },
  Domain: { Feishu: "feishu", Lark: "lark" },
  AppType: { SelfBuild: 0 },
  Client: class {
    request = sdk.request;
  },
}));

test.each([1796126400000, 1796126400123])(
  "root-only prompt sends seconds to the real adapter while filtering at millisecond cutoff %i",
  async (cutoff) => {
    const logger = pino({ level: "silent" });
    const adapter = new OfficialLarkChannelClientAdapter({ logger });
    const message = (id: string, time: number) => ({
      message_id: id,
      chat_id: "oc_chat",
      root_id: "om_root",
      create_time: String(time),
      sender_name: "Earlier author",
      body: { content: JSON.stringify({ text: id }) },
    });
    const evidence = [
      message("older_evidence", cutoff - 1000),
      message("same_second_future", cutoff + 1),
    ];
    sdk.request.mockReset().mockImplementation(async (request) => ({
      code: 0,
      data: {
        // Model the reported Lark boundary: a millisecond end_time loses older evidence.
        items: request.params.end_time <= Math.ceil(cutoff / 1000) ? evidence : [],
      },
    }));
    const prompt = await buildLarkEventHistoryPrompt({
      adapter,
      config: {
        appId: "cli_source",
        appSecret: "secret",
        domain: "feishu",
      } as StoredLarkChannelConfig,
      event: {
        eventId: "evt_current",
        messageId: "om_current",
        chatId: "oc_chat",
        chatType: "group",
        threadId: null,
        rootMessageId: "om_root",
        parentMessageId: null,
        quotedMessageId: null,
        openId: "ou_user",
        unionId: null,
        displayName: "User",
        topicName: "Question",
        text: "Current question",
        createTime: cutoff,
        mentions: [],
      } satisfies NormalizedLarkMessageEvent,
      threadId: "",
      previousMentionAt: null,
      logger,
    });
    expect(sdk.request).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        url: "/open-apis/im/v1/messages",
        params: expect.objectContaining({
          container_id_type: "chat",
          container_id: "oc_chat",
          page_size: 50,
          sort_type: "ByCreateTimeDesc",
          end_time: Math.ceil(cutoff / 1000),
        }),
      }),
      undefined,
    );
    expect(prompt).toContain("older_evidence");
    expect(prompt).not.toContain("same_second_future");
  },
);

test.each(["success", "denied"] as const)(
  "source-user quoted history never calls the bot reader: %s",
  async (outcome) => {
    const botGet = vi.fn(async () => {
      throw new Error("Bot source read forbidden");
    });
    const sourceGet = vi.fn(async () => {
      if (outcome === "denied")
        throw new LarkHistoryAuthorizationError("history_user_access_denied");
      return {
        message_id: "om_quote",
        chat_id: "oc_private",
        msg_type: "text",
        body: { content: JSON.stringify({ text: "SOURCE_USER_QUOTED_CONTEXT" }) },
      };
    });
    const reading = buildLarkEventHistoryPrompt({
      adapter: { getMessage: botGet } as unknown as OfficialLarkChannelClientAdapter,
      config: { appId: "cli_source", appSecret: "secret" } as StoredLarkChannelConfig,
      sourceHistory: {
        get: sourceGet,
        list: vi.fn(),
        resource: vi.fn(),
      } satisfies LarkHistoryTransport,
      event: {
        eventId: "evt",
        messageId: "om_current",
        chatId: "oc_private",
        chatType: "p2p",
        threadId: null,
        rootMessageId: null,
        quotedMessageId: "om_quote",
        openId: "ou_peer",
        unionId: null,
        displayName: "Peer",
        topicName: "",
        text: "Read this quote",
        createTime: Date.now(),
        mentions: [],
      },
      threadId: "",
      previousMentionAt: null,
      logger: pino({ level: "silent" }),
    });
    if (outcome === "denied") await expect(reading).rejects.toThrow("history_user_access_denied");
    else expect(await reading).toContain("SOURCE_USER_QUOTED_CONTEXT");
    expect(botGet).not.toHaveBeenCalled();
    expect(sourceGet).toHaveBeenCalledWith("om_quote", false);
    expect(sourceGet).toHaveBeenCalledWith("om_quote", true);
  },
);

test.each(["thread", "root-only"] as const)(
  "reads source-user %s history without a bot fallback and reports further pages",
  async (scope) => {
    const botList = vi.fn(async () => {
      throw new Error("Bot history forbidden");
    });
    const cutoff = Date.now();
    const sourceList = vi.fn(async () => ({
      items: [
        {
          message_id: "om_previous",
          chat_id: "oc_private",
          root_id: "om_root",
          create_time: String(cutoff - 1000),
          body: { content: JSON.stringify({ text: "SOURCE_USER_TOPIC" }) },
        },
      ],
      nextToken: "next_page",
    }));
    const prompt = await buildLarkEventHistoryPrompt({
      adapter: {
        listChatMessages: botList,
        listThreadMessages: botList,
      } as unknown as OfficialLarkChannelClientAdapter,
      config: { appId: "cli_source", appSecret: "secret" } as StoredLarkChannelConfig,
      sourceHistory: { get: vi.fn(), list: sourceList, resource: vi.fn() },
      event: {
        eventId: "evt",
        messageId: "om_current",
        chatId: "oc_private",
        chatType: "p2p",
        threadId: scope === "thread" ? "omt_private" : null,
        rootMessageId: "om_root",
        openId: "ou_peer",
        unionId: null,
        displayName: "Peer",
        topicName: "",
        text: "Question",
        createTime: cutoff,
        mentions: [],
      },
      threadId: scope === "thread" ? "omt_private" : "",
      previousMentionAt: null,
      logger: pino({ level: "silent" }),
    });
    expect(sourceList).toHaveBeenCalledExactlyOnceWith({
      chatId: "oc_private",
      threadId: scope === "thread" ? "omt_private" : null,
      beforeTime: cutoff,
      limit: 100,
    });
    expect(prompt).toContain("SOURCE_USER_TOPIC");
    expect(prompt).toContain("history_may_be_truncated");
    expect(botList).not.toHaveBeenCalled();
  },
);
