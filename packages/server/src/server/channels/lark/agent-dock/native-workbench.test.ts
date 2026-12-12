import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import { LarkChannelStore } from "../lark-channel-store.js";
import {
  OfficialLarkChannelClientAdapter,
  type LarkChannelClientAdapter,
} from "../lark-client-adapter.js";
import type { LarkCardAction, LarkCardEventHandlers } from "../lark-transport-types.js";
import { NativeWorkbenchLark } from "./native-notifications.js";
import { withNativeRecoveryCallbacks } from "./native-workbench.js";

const homes: string[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })));
});
async function fixture() {
  const home = await mkdtemp(path.join(tmpdir(), "native-workbench-callbacks-"));
  homes.push(home);
  const logger = pino({ level: "silent" });
  const store = await LarkChannelStore.open({ paseoHome: home, logger });
  const bot = await store.configure({
    createNew: true,
    appId: "app",
    appSecret: "secret",
    domain: "feishu",
  });
  const notifications = new NativeWorkbenchLark(path.join(home, "receipts.json"), {
    bots: () => [],
    binding: async () => null,
    source: async () => ({ source: "web", originalChatId: null }),
    send: async () => {
      throw new Error("External writes forbidden");
    },
    patch: async () => {
      throw new Error("External writes forbidden");
    },
    invoke: async () => {
      throw new Error("Unexpected invocation");
    },
  });
  const action = vi
    .spyOn(notifications, "action")
    .mockResolvedValue({ toast: { type: "success", content: "Accepted" } });
  const adapter = new OfficialLarkChannelClientAdapter({ logger });
  let callbacks: LarkCardEventHandlers | undefined;
  const startEvents = vi
    .spyOn(adapter, "startEvents")
    .mockImplementation(async (_config, _handler, handlers) => {
      callbacks = handlers;
      return { close: async () => {} };
    });
  const decorated = withNativeRecoveryCallbacks(adapter, store, notifications);
  const event: LarkCardAction = {
    appId: "app",
    chatId: "chat",
    messageId: "message",
    userOpenId: "ou_owner",
    value: { kind: "agent_dock_recovery" },
    formValue: {},
  };
  const handler = vi.fn<Parameters<LarkChannelClientAdapter["startEvents"]>[1]>(async () => {});
  return {
    store,
    bot,
    decorated,
    handler,
    action,
    event,
    startEvents,
    callbacks: () => callbacks!,
  };
}
it("preserves official non-recovery callbacks and delegates authenticated recovery actions", async () => {
  const f = await fixture();
  const onCardAction = vi.fn<LarkCardEventHandlers["onCardAction"]>(async () => ({
    toast: { type: "info", content: "Existing handler" },
  }));
  const onMessageDeleted = vi.fn<NonNullable<LarkCardEventHandlers["onMessageDeleted"]>>(
    async () => {},
  );
  const onReaction = vi.fn<NonNullable<LarkCardEventHandlers["onReaction"]>>(async () => {});
  await f.decorated.startEvents(f.bot.config, f.handler, {
    onCardAction,
    onMessageDeleted,
    onReaction,
  });
  expect(f.startEvents.mock.calls[0]![1]).toBe(f.handler);
  expect(f.callbacks().onMessageDeleted).toBe(onMessageDeleted);
  expect(f.callbacks().onReaction).toBe(onReaction);
  const other = { ...f.event, value: { kind: "existing" } };
  await f.callbacks().onCardAction(other);
  expect(onCardAction).toHaveBeenCalledWith(other);
  await f.callbacks().onCardAction(f.event);
  expect(f.action).toHaveBeenCalledWith(f.bot.id, f.event);
  expect(onCardAction).toHaveBeenCalledTimes(1);
});
it("rejects retired callback credentials before native recovery dispatch", async () => {
  const f = await fixture();
  await f.decorated.startEvents(f.bot.config, f.handler);
  await f.store.configure({
    botId: f.bot.id,
    appId: "app",
    appSecret: "rotated",
    domain: "feishu",
  });
  expect((await f.callbacks().onCardAction(f.event)).toast.type).toBe("error");
  expect(f.action).not.toHaveBeenCalled();
});
it("binds recovery callbacks to the receiving application even when revisions match", async () => {
  const f = await fixture();
  await f.decorated.startEvents({ ...f.bot.config, appId: "another-app" }, f.handler);
  expect((await f.callbacks().onCardAction(f.event)).toast.type).toBe("error");
  expect(f.action).not.toHaveBeenCalled();
});
