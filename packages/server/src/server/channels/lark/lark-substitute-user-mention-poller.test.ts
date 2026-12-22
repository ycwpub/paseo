import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, expect, it, vi } from "vitest";
import type { LarkSubstituteMode } from "@getpaseo/protocol/messages";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { LarkSubstituteUserMentionPoller } from "./lark-substitute-user-mention-poller.js";

const mode = {
  id: "m1",
  botId: "b1",
  enabled: true,
  groupScan: { enabled: false },
  privateScan: { enabled: false },
} as LarkSubstituteMode;
const source = (id = "om_1", openId = "ou_me") =>
  ({
    eventId: id,
    messageId: id,
    chatId: "oc_unknown",
    chatType: "group",
    openId: "ou_sender",
    senderType: "user",
    threadId: null,
    rootMessageId: null,
    unionId: null,
    displayName: "Sender",
    topicName: "Question",
    text: "@me question",
    createTime: Date.parse("2026-12-03T04:00:00Z"),
    mentions: [{ key: null, name: "Me", openId, userId: null, appId: null, idType: "open_id" }],
  }) as NormalizedLarkMessageEvent;
let home = "";
let poller: LarkSubstituteUserMentionPoller;
afterEach(async () => {
  await poller?.stop();
  vi.useRealTimers();
  if (home) await rm(home, { recursive: true, force: true });
});
async function harness() {
  home = await mkdtemp(path.join(tmpdir(), "lark-mentions-"));
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-03T04:01:00Z"));
  const search = vi.fn(async () => [source()]);
  const onMessage = vi.fn(async () => {});
  const onFailure = vi.fn();
  const options = {
    paseoHome: home,
    logger: pino({ level: "silent" }),
    getAppId: () => "app1",
    getAuthorizedUserOpenId: () => "ou_me",
    search,
    onMessage,
    onFailure,
  };
  poller = await LarkSubstituteUserMentionPoller.open(options);
  return { search, onMessage, onFailure, options };
}
it("starts continuous discovery with group and private scans disabled", async () => {
  const h = await harness();
  poller.sync([mode]);
  await poller.runBot("b1");
  expect(h.onMessage).toHaveBeenCalledWith(
    "b1",
    expect.objectContaining({
      chatId: "oc_unknown",
      eventId: "user-mention:om_1",
    }),
  );
  await vi.advanceTimersByTimeAsync(30000);
  await poller.runBot("b1");
  expect(h.search).toHaveBeenCalledTimes(2);
});
it("shares search per application and validates explicit mention and human sender", async () => {
  const h = await harness();
  h.search.mockResolvedValue([
    source(),
    source("om_other", "ou_other"),
    { ...source("om_bot"), senderType: "app" },
    { ...source("om_private"), chatType: "p2p" },
  ]);
  poller.sync([mode, { ...mode, id: "m2" }]);
  await poller.runBot("b1");
  expect(h.search).toHaveBeenCalledTimes(1);
  expect(h.onMessage).toHaveBeenCalledTimes(1);
});
it("retains the window on failure and persists the cursor across restart", async () => {
  const h = await harness();
  h.search.mockRejectedValueOnce(new Error("temporarily unavailable"));
  poller.sync([mode]);
  await poller.runBot("b1");
  expect(h.onFailure).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(30000);
  await poller.runBot("b1");
  const first = h.search.mock.calls[0]?.[1];
  expect(h.search.mock.calls[1]?.[1].start).toEqual(first?.start);
  await poller.stop();
  vi.setSystemTime(new Date("2026-12-03T04:20:00Z"));
  poller = await LarkSubstituteUserMentionPoller.open(h.options);
  poller.sync([mode]);
  await poller.runBot("b1");
  expect(h.search.mock.calls.at(-1)?.[1].start.getTime()).toBeLessThan(
    Date.parse("2026-12-03T04:02:00Z"),
  );
});
it("does not dispatch after disabling while a search is in flight", async () => {
  const h = await harness();
  let release!: (events: NormalizedLarkMessageEvent[]) => void;
  h.search.mockImplementation(
    () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  );
  poller.sync([mode]);
  await vi.waitFor(() => expect(h.search).toHaveBeenCalled());
  poller.sync([]);
  release([source()]);
  await vi.advanceTimersByTimeAsync(0);
  expect(h.onMessage).not.toHaveBeenCalled();
});
