import { expect, test, vi } from "vitest";
import { createPluginNativeBridge } from "@getpaseo/plugin/server";
import type { StoredLarkChannelConfig } from "../lark-channel-store.js";
import { NativeWorkbenchDrafts, type NativeWorkbenchDraftDependencies } from "./native-drafts.js";
import { createNativeWorkbenchHost } from "./native-workbench.js";
import type { NativeWorkbenchRecovery } from "./native-recovery.js";
import type { NativeWorkbenchLark } from "./native-notifications.js";

function fixture() {
  const bot = {
    id: "bot",
    config: {
      enabled: true,
      appId: "app",
      appSecret: "host-only",
      credentialRevision: "revision-1",
    } as StoredLarkChannelConfig,
    authorizedOpenIds: ["ou_owner"],
  };
  const binding = {
    agentId: "main",
    botId: "bot",
    appId: "app",
    chatId: "oc_origin",
    operatorOpenId: "ou_owner",
  };
  const host = {
    bots: vi.fn<NativeWorkbenchDraftDependencies["bots"]>(() => [bot]),
    ownerExists: vi.fn<NativeWorkbenchDraftDependencies["ownerExists"]>(async () => true),
    binding: vi.fn<NativeWorkbenchDraftDependencies["binding"]>(async () => binding),
    chats: vi.fn<NativeWorkbenchDraftDependencies["chats"]>(async () => [
      { appId: "app", chatId: "oc_target" },
    ]),
    users: vi.fn<NativeWorkbenchDraftDependencies["users"]>(async () => [
      { appId: "app", openId: "ou_person" },
    ]),
    message: vi.fn<NativeWorkbenchDraftDependencies["message"]>(async () => ({
      chat_id: "oc_target",
    })),
    send: vi.fn<NativeWorkbenchDraftDependencies["send"]>(async () => ({
      messageId: "om_sent",
      threadId: null,
    })),
  } satisfies NativeWorkbenchDraftDependencies;
  return { host, bot, binding, drafts: new NativeWorkbenchDrafts(host) };
}
const input = {
  ownerAgentId: "main",
  chat: "Operations",
  text: "Draft body",
  idempotencyKey: "draft-1",
};

test("typed authenticated bridge resolves native chat, reply, mentions and stable delivery key", async () => {
  const f = fixture();
  const dispatch = createNativeWorkbenchHost(
    {} as NativeWorkbenchRecovery,
    {} as NativeWorkbenchLark,
    f.drafts,
  );
  const bridge = createPluginNativeBridge((request) => dispatch("agent-dock-workbench", request));
  const draft = { ...input, replyTo: "om_source", inThread: true, at: ["Person", "all"] };
  expect(await bridge.sendLarkDraft(draft)).toEqual({ messageId: "om_sent", chatId: "oc_target" });
  expect(f.host.chats).toHaveBeenCalledWith("app", "Operations");
  expect(f.host.users).toHaveBeenCalledWith("app", ["Person"]);
  expect(f.host.send).toHaveBeenCalledWith(
    f.bot.config,
    expect.objectContaining({
      chatId: "oc_target",
      replyMessageId: "om_source",
      inThread: true,
      msgType: "text",
      content: JSON.stringify({
        text: '<at user_id="ou_person"></at> <at user_id="all"></at> Draft body',
      }),
      uuid: expect.any(String),
    }),
  );
  await bridge.sendLarkDraft(draft);
  expect(f.host.send.mock.calls[0]?.[1].uuid).toBe(f.host.send.mock.calls[1]?.[1].uuid);
  await expect(dispatch("other-plugin", { method: "lark.draft", input })).rejects.toThrow(
    /authorized/,
  );
  expect(f.host.send).toHaveBeenCalledTimes(2);
});

test("unbound local owner uses only a unique enabled native bot and explicit non-thread reply", async () => {
  const f = fixture();
  f.host.binding.mockResolvedValue(null);
  await f.drafts.send({ ...input, chat: "oc_target", replyTo: "om_source" });
  expect(f.host.send).toHaveBeenCalledWith(
    f.bot.config,
    expect.objectContaining({ inThread: false }),
  );
  f.host.bots.mockReturnValue([f.bot, { ...f.bot, id: "second" }]);
  await expect(f.drafts.send(input)).rejects.toThrow(/ambiguous/i);
  expect(f.host.send).toHaveBeenCalledTimes(1);
});

test("rejects missing or ambiguous native targets and mentions without sending", async () => {
  const f = fixture();
  f.host.chats.mockResolvedValue([]);
  await expect(f.drafts.send(input)).rejects.toThrow(/chat/i);
  f.host.chats.mockResolvedValue([
    { appId: "app", chatId: "oc_one" },
    { appId: "app", chatId: "oc_two" },
  ]);
  await expect(f.drafts.send(input)).rejects.toThrow(/chat/i);
  f.host.chats.mockResolvedValue([{ appId: "app", chatId: "oc_target" }]);
  f.host.users.mockResolvedValue([]);
  await expect(f.drafts.send({ ...input, at: ["Unknown"] })).rejects.toThrow(/mention/i);
  expect(f.host.send).not.toHaveBeenCalled();
});

test("fails closed on revoked binding, credential change, cross-chat reply or unknown owner", async () => {
  const f = fixture();
  f.host.ownerExists.mockResolvedValue(false);
  await expect(f.drafts.send(input)).rejects.toThrow(/owner/i);
  f.host.ownerExists.mockResolvedValue(true);
  f.bot.authorizedOpenIds = [];
  await expect(f.drafts.send(input)).rejects.toThrow(/binding/i);
  f.bot.authorizedOpenIds = ["ou_owner"];
  f.host.message.mockResolvedValue({ chat_id: "oc_other" });
  await expect(f.drafts.send({ ...input, replyTo: "om_source" })).rejects.toThrow(/chat/i);
  f.host.chats.mockImplementation(async () => {
    f.bot.config = { ...f.bot.config, credentialRevision: "revision-2" };
    return [{ appId: "app", chatId: "oc_target" }];
  });
  await expect(f.drafts.send(input)).rejects.toThrow(/changed/i);
  expect(f.host.send).not.toHaveBeenCalled();
});
