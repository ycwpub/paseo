import { Readable } from "node:stream";
import { beforeEach, expect, test, vi } from "vitest";
import { createLarkHistoryTransport } from "./lark-history-transport.js";
import { LarkInvocationHistoryReader } from "./lark-invocation-history.js";
import type { LarkInvocationContext } from "./lark-invocation-context.js";
import type { StoredLarkChannelConfig } from "./lark-channel-store.js";

const sdk = vi.hoisted(() => ({
  request: vi.fn(),
  resource: vi.fn(),
  clients: [] as Record<string, unknown>[],
}));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  Domain: { Feishu: "feishu", Lark: "lark" },
  AppType: { SelfBuild: 0 },
  withUserAccessToken: (token: string) => ({ userAccessToken: token }),
  defaultHttpInstance: { request: vi.fn() },
  Client: class {
    request = sdk.request;
    im = { v1: { messageResource: { get: sdk.resource } } };
    constructor(options: Record<string, unknown>) {
      sdk.clients.push(options);
    }
  },
}));

const config = {
  appId: "cli_source",
  appSecret: "SECRET",
  domain: "feishu",
} as StoredLarkChannelConfig;
const context: LarkInvocationContext = {
  invocationId: "00000000-0000-4000-8000-000000000001",
  agentId: "agent",
  receivingBotId: "bot-relay",
  receivingAppId: "cli_relay",
  historyBotId: "bot-source",
  historyAppId: "cli_source",
  historyUserOpenId: "ou_authorized",
  userId: "ou_sender",
  chatId: "oc_private",
  threadId: null,
  rootMessageId: null,
  historyScope: "chat",
  messageId: "om-source",
  quotedMessageId: null,
  beforeTime: 2000,
  expiresAt: Date.now() + 60_000,
};
const message = {
  message_id: "om-source",
  chat_id: "oc_private",
  create_time: "1000",
  msg_type: "image",
  body: { content: '{"image_key":"img-private"}' },
};
beforeEach(() => {
  sdk.clients.length = 0;
  sdk.request.mockReset().mockResolvedValue({ code: 0, data: { items: [message] } });
  sdk.resource
    .mockReset()
    .mockResolvedValue({ getReadableStream: () => Readable.from([Buffer.from("image")]) });
});

test.each(["bot", "user"] as const)(
  "history list, both representations and resource use one %s identity",
  async (identity) => {
    const transport =
      identity === "user"
        ? createLarkHistoryTransport(config, "SOURCE_TOKEN")
        : createLarkHistoryTransport(config);
    await transport.list({
      chatId: "oc_private",
      threadId: "omt_topic",
      beforeTime: 2000,
      limit: 100,
      token: "next",
    });
    await transport.get("om-source", false);
    await transport.get("om-source", true);
    await transport.resource("om-source", "img-private", "image");
    expect(sdk.request.mock.calls.map((call) => call[1])).toEqual(
      Array(3).fill(identity === "user" ? { userAccessToken: "SOURCE_TOKEN" } : undefined),
    );
    expect(sdk.resource.mock.calls[0]?.[1]).toEqual(
      identity === "user" ? { userAccessToken: "SOURCE_TOKEN" } : undefined,
    );
    expect(sdk.request.mock.calls[0]?.[0]).toMatchObject({
      method: "GET",
      params: {
        container_id_type: "thread",
        container_id: "omt_topic",
        page_size: 50,
        page_token: "next",
        end_time: 2,
      },
      timeout: 15_000,
      maxContentLength: 1024 * 1024,
    });
    expect(sdk.request.mock.calls[2]?.[0].params).toEqual({
      card_msg_content_type: "user_card_content",
    });
    expect(sdk.clients[0]?.logger).toBeDefined();
  },
);

test("empty explicitly supplied user auth cannot become bot auth", () => {
  expect(() => createLarkHistoryTransport(config, "")).toThrow("user access token");
  expect(sdk.clients).toHaveLength(0);
});

test.each(["index", "message", "resource"] as const)(
  "a denied user %s read remains explicit and never falls back",
  async (operation) => {
    const denied = { code: 99991679, msg: "PRIVATE Authorization: Bearer SOURCE_TOKEN" };
    const transport = createLarkHistoryTransport(config, "SOURCE_TOKEN");
    const reader = new LarkInvocationHistoryReader(context, transport);
    let result: Promise<unknown>;
    if (operation === "index") {
      sdk.request.mockResolvedValue(denied);
      result = reader.index();
    } else if (operation === "message") {
      sdk.request
        .mockResolvedValueOnce({ code: 0, data: { items: [message] } })
        .mockResolvedValueOnce(denied);
      result = reader.message("om-source");
    } else {
      sdk.resource.mockRejectedValue({ response: { status: 403, data: denied } });
      result = reader.attachment("om-source", "img-private");
    }
    const error = await result.catch((failure: unknown) => failure);
    expect(String(error)).toContain("history_user_access_denied");
    expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(
      /PRIVATE|SOURCE_TOKEN|Authorization: Bearer/,
    );
    expect(
      [...sdk.request.mock.calls, ...sdk.resource.mock.calls].every(
        (call) => call[1]?.userAccessToken === "SOURCE_TOKEN",
      ),
    ).toBe(true);
  },
);

test("revoked authorization after validation is an explicit read error", async () => {
  sdk.request.mockRejectedValue({
    response: { status: 401, data: { code: 99991672, msg: "SOURCE_TOKEN" } },
  });
  const reader = new LarkInvocationHistoryReader(
    context,
    createLarkHistoryTransport(config, "SOURCE_TOKEN"),
  );
  await expect(reader.index()).rejects.toThrow("history_user_authorization_required");
});

test("non-auth bot transport failures remain sanitized", async () => {
  sdk.request.mockRejectedValue({ response: { status: 500, data: { msg: "PRIVATE SECRET" } } });
  const error = await createLarkHistoryTransport(config)
    .get("om-source", false)
    .catch((failure: unknown) => failure);
  expect(error).toBeInstanceOf(Error);
  expect(`${String(error)} ${JSON.stringify(error)}`).not.toMatch(/PRIVATE|SECRET/);
});
