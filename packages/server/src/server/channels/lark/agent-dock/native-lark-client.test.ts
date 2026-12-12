import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LarkChannelStore } from "../lark-channel-store.js";
import { OfficialLarkChannelClientAdapter } from "../lark-client-adapter.js";
import { createNativeWorkbenchLarkClient } from "./native-lark-client.js";
import { NativeLarkRejected } from "./native-notifications.js";

const sdk = vi.hoisted(() => ({ request: vi.fn(), options: [] as Record<string, unknown>[] }));
vi.mock("@larksuiteoapi/node-sdk", () => ({
  defaultHttpInstance: { request: sdk.request },
  Domain: { Feishu: "feishu", Lark: "lark" },
  AppType: { SelfBuild: 0 },
  Client: class {
    request = sdk.request;
    constructor(options: Record<string, unknown>) {
      sdk.options.push(options);
    }
  },
}));
let home: string;
let store: LarkChannelStore;
let botId: string;
const logger = pino({ level: "silent" });
beforeEach(async () => {
  sdk.options.length = 0;
  sdk.request
    .mockReset()
    .mockResolvedValue({ code: 0, data: { message_id: "message", chat_id: "chat" } });
  home = await mkdtemp(path.join(tmpdir(), "native-lark-sdk-"));
  store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    createNew: true,
    appId: "app",
    appSecret: "secret",
    domain: "feishu",
  });
  botId = bot.id;
  await store.setEnabled(botId, true);
});
afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});
const target = () => ({
  botId,
  appId: "app",
  receiveId: "ou_owner",
  receiveIdType: "open_id" as const,
  operatorOpenId: "ou_owner",
  fingerprint: "v1",
  route: "fallback" as const,
});
const client = () =>
  createNativeWorkbenchLarkClient(store, new OfficialLarkChannelClientAdapter({ logger }));
it("sends bot-authenticated native interactive messages with typed target, uuid and bounded timeout", async () => {
  expect(await client().send(target(), { schema: "2.0" }, "delivery-id")).toEqual({
    messageId: "message",
    chatId: "chat",
  });
  expect(sdk.request).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "POST",
      url: "/open-apis/im/v1/messages",
      timeout: 8000,
      params: { receive_id_type: "open_id" },
      data: {
        receive_id: "ou_owner",
        msg_type: "interactive",
        content: '{"schema":"2.0"}',
        uuid: "delivery-id",
      },
    }),
  );
  expect(sdk.options[0]).toMatchObject({ appId: "app", appSecret: "secret", domain: "feishu" });
});
it("reads the authoritative application owner open_id from the native application API", async () => {
  sdk.request.mockResolvedValue({ code: 0, data: { app: { owner: { owner_id: "ou_owner" } } } });
  expect(await client().appOwner!(botId)).toBe("ou_owner");
  expect(sdk.request).toHaveBeenCalledWith(
    expect.objectContaining({
      method: "GET",
      url: "/open-apis/application/v6/applications/app",
      params: { lang: "zh_cn", user_id_type: "open_id" },
      timeout: 8000,
    }),
  );
});
it("treats native API rejection with null data as definite failure, permitting fallback", async () => {
  sdk.request.mockResolvedValue({ code: 99991672, data: null, msg: "missing permission" });
  await expect(client().send(target(), {}, "id")).rejects.toBeInstanceOf(NativeLarkRejected);
});
it("treats incomplete delivery acknowledgements as uncertain, never definite rejection", async () => {
  sdk.request.mockResolvedValue({ code: 0, data: { message_id: "message" } });
  await expect(client().send(target(), {}, "id")).rejects.not.toBeInstanceOf(NativeLarkRejected);
});
it("rejects retired credentials without contacting the platform", async () => {
  await store.setEnabled(botId, false);
  await expect(client().send(target(), {}, "id")).rejects.toBeInstanceOf(NativeLarkRejected);
  expect(sdk.request).not.toHaveBeenCalled();
});
