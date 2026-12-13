import { expect, test } from "vitest";
import type { LarkCommandConfig } from "@getpaseo/protocol/channel/lark/command-types";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import { normalizeLarkApiMessage, normalizeLarkMessageEvent } from "./lark-message-format.js";
import { routeLarkCommand, formatLarkCommandHelp } from "./lark-command-router.js";

export const commandConfig: LarkCommandConfig = {
  id: "task",
  name: "Investigate",
  description: "Read an alert",
  command: "c1",
  enabled: true,
  botId: "bot",
  prompt: "Read only",
  target: {
    kind: "workspace",
    provider: "claude",
    model: "model",
    cwd: "/repo",
    workspaceId: null,
    projectId: "project",
  },
  createdAt: "2026-12-14T00:00:00.000Z",
  updatedAt: "2026-12-14T00:00:00.000Z",
};
export function commandEvent(
  text = "@_user_1 /c1 investigate",
  id = "message",
): NormalizedLarkMessageEvent {
  return {
    eventId: `event-${id}`,
    messageId: id,
    chatId: "chat",
    chatType: "group",
    rootMessageId: "root",
    threadId: "thread",
    openId: "human",
    unionId: null,
    displayName: "Human",
    topicName: "Alerts",
    text,
    createTime: Date.now(),
    mentions: [
      {
        key: "@_user_1",
        name: "Bot",
        openId: "ou_bot",
        appId: null,
        userId: null,
        idType: "open_id",
      },
    ],
  };
}
const identity = { openId: "ou_bot", appId: "cli_bot" };
test("routes adjacent authenticated at/text nodes after live and API post normalization", () => {
  const content = JSON.stringify({
    content: [
      [
        { tag: "at", user_id: "ou_bot", user_name: "Bot" },
        { tag: "text", text: "/c1 investigate" },
      ],
    ],
  });
  const message = { message_id: "post", chat_id: "chat", chat_type: "group" };
  const events = [
    normalizeLarkMessageEvent({
      event_id: "post-event",
      message: { ...message, message_type: "post", content },
    }),
    normalizeLarkApiMessage({ ...message, msg_type: "post", body: { content } }, "chat"),
  ];
  for (const event of events) {
    expect(event?.text).toBe("@Bot/c1 investigate");
    expect(event?.mentions).toEqual([
      { key: null, name: "Bot", openId: "ou_bot", appId: null, userId: null, idType: "open_id" },
    ]);
    expect(routeLarkCommand("bot", event!, identity, [commandConfig])).toMatchObject({
      kind: "task",
      request: "investigate",
      event: { text: "investigate" },
    });
  }
});
test.each(["@BotImposter/c1 investigate", "@Fake/c1 investigate", "@Bot/c10 investigate"])(
  "does not strip fake names or relax command token boundaries: %s",
  (text) => {
    expect(routeLarkCommand("bot", commandEvent(text), identity, [commandConfig])).toBeNull();
  },
);
test("plain post text imitating an adjacent bot mention cannot authenticate a command", () => {
  const event = normalizeLarkMessageEvent({
    message: {
      message_id: "fake-post",
      chat_id: "chat",
      message_type: "post",
      content: JSON.stringify({ content: [[{ tag: "text", text: "@Bot/c1 investigate" }]] }),
    },
  });
  expect(event?.text).toBe("@Bot/c1 investigate");
  expect(event?.mentions).toBeUndefined();
  expect(routeLarkCommand("bot", event!, identity, [commandConfig])).toBeNull();
});
test.each([
  "@_user_1 /C1 investigate",
  '<at user_id="ou_bot">Bot</at> /c1 investigate',
  "@Bot\u00a0/c1 investigate",
])("matches normalized first full token: %s", (text) => {
  expect(routeLarkCommand("bot", commandEvent(text), identity, [commandConfig])).toMatchObject({
    kind: "task",
    request: "investigate",
    config: commandConfig,
  });
});
test.each(["@_user_1 /c10 x", "@_user_1 /c1,x", "@_user_1 please /c1 x", "@_user_1 /missing x"])(
  "leaves unmatched routing unchanged: %s",
  (text) => {
    expect(routeLarkCommand("bot", commandEvent(text), identity, [commandConfig])).toBeNull();
  },
);
test("requires an actual current-bot mention, even in private chat", () => {
  expect(
    routeLarkCommand("bot", { ...commandEvent("/c1 x"), chatType: "p2p", mentions: [] }, identity, [
      commandConfig,
    ]),
  ).toBeNull();
  expect(
    routeLarkCommand("bot", commandEvent(), { openId: "other", appId: null }, [commandConfig]),
  ).toBeNull();
  expect(routeLarkCommand("other", commandEvent(), identity, [commandConfig])).toBeNull();
  expect(
    routeLarkCommand("bot", commandEvent(), identity, [{ ...commandConfig, enabled: false }]),
  ).toBeNull();
});
test("help lists all this bot's commands including disabled; attachments survive stripping", () => {
  expect(routeLarkCommand("bot", commandEvent("@_user_1 /help"), identity, [])).toEqual({
    kind: "help",
  });
  expect(
    formatLarkCommandHelp("bot", [
      commandConfig,
      { ...commandConfig, id: "two", command: "c2", enabled: false },
      { ...commandConfig, botId: "other", command: "secret" },
    ]),
  ).toMatch(/\/c1.*Read an alert[\s\S]*\/c2.*停用/);
  expect(formatLarkCommandHelp("bot", [])).toContain("暂无");
  const event = {
    ...commandEvent("@_user_1 /c1"),
    resources: [{ type: "file" as const, key: "file", name: "log.txt" }],
  };
  expect(routeLarkCommand("bot", event, identity, [commandConfig])).toMatchObject({
    request: "",
    event: { text: "", resources: event.resources },
  });
});
