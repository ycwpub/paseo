import pino from "pino";
import { expect, test, vi } from "vitest";
import { OfficialLarkChannelClientAdapter } from "./lark-client-adapter.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";
import { buildLarkEventHistoryPrompt } from "./lark-event-history-prompt.js";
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
