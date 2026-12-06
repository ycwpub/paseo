import { describe, expect, test } from "vitest";
import type { StoredLarkChannelBot } from "./lark-channel-store.js";
import { requireLarkTaskBotIdentity } from "./lark-task-bot-identity.js";

const bot = {
  id: "bot-a",
  config: { enabled: true, appId: "cli_a", appSecret: "secret-a" },
} as StoredLarkChannelBot;

describe("Lark task bot identity", () => {
  test("accepts the original bot and application and legacy tasks with the same bot ID", () => {
    expect(
      requireLarkTaskBotIdentity({
        task: { botId: "bot-a", botAppId: "cli_a" },
        configuredBotId: "bot-a",
        bot,
      }),
    ).toBe(bot);
    expect(
      requireLarkTaskBotIdentity({
        task: { botId: "bot-a" },
        configuredBotId: "bot-a",
        bot,
      }),
    ).toBe(bot);
  });

  test.each([
    { configuredBotId: "bot-b", bot },
    { configuredBotId: "bot-a", bot: null },
    { configuredBotId: "bot-a", bot: { ...bot, config: { ...bot.config, appId: "cli_b" } } },
    { configuredBotId: "bot-a", bot: { ...bot, config: { ...bot.config, enabled: false } } },
  ])("refuses a changed or unavailable binding before any original message read", (input) => {
    expect(() =>
      requireLarkTaskBotIdentity({
        ...input,
        task: { botId: "bot-a", botAppId: "cli_a" },
      }),
    ).toThrow(/机器人/);
  });
});
