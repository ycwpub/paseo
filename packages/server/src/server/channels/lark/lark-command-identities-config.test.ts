import { expect, test } from "vitest";
import { effectiveLarkCommandConfig } from "./lark-command-config.js";
import type { LarkCommandConfigCreateInput } from "@getpaseo/protocol/channel/lark/command-types";
import { routeLarkCommand } from "./lark-command-router.js";

const config: LarkCommandConfigCreateInput = {
  botId: "bot",
  command: "c1",
  name: "Task",
  description: "",
  prompt: "",
  enabled: true,
  target: {
    kind: "workspace",
    provider: "claude",
    cwd: "/own",
    workspaceId: null,
    projectId: "own",
  },
};
const botBase = {
  ...config,
  appId: "app",
  appSecret: "secret",
  encryptKey: null,
  verificationToken: null,
  domain: "feishu" as const,
  substitute: { enabled: false, openId: null, name: null },
};
test.each([undefined, "", "【值班助手】"])(
  "inherited answer label %s belongs to the command",
  (replySignature) => {
    expect(
      effectiveLarkCommandConfig({ ...config, targetMode: "inherit", replySignature }, botBase)
        .replySignature,
    ).toBe(replySignature ?? "【机器人代答】");
  },
);
test.each([undefined, true, false])(
  "inherited reply mention %s belongs to the command",
  (enabled) => {
    const effective = effectiveLarkCommandConfig(
      { ...config, targetMode: "inherit", replyMentionSender: enabled },
      { ...botBase, replyMentionSender: enabled === false },
    );
    expect(effective.replyMentionSender).toBe(enabled !== false);
  },
);
test("inherit tracks current bot settings and deep copies all target/reply/retention values", () => {
  const bot = {
    ...botBase,
    target: {
      kind: "team" as const,
      teamId: "team",
      provider: "codex",
      model: "current",
      cwd: "/current",
      workspaceId: null,
      projectId: "current",
      modeId: "mode",
      thinkingOptionId: "high",
    },
    replyMode: "quote" as const,
    replyMentionSender: false,
    voiceMessageEnabled: true,
    answerEvaluationEnabled: true,
    autoArchiveAgent: false,
    autoDeleteAgent: true,
    autoArchiveDays: 4,
  };
  const first = effectiveLarkCommandConfig({ ...config, targetMode: "inherit" }, bot);
  bot.target.model = "new";
  bot.autoArchiveDays = 7;
  const next = effectiveLarkCommandConfig({ ...config, targetMode: "inherit" }, bot);
  expect(first).toMatchObject({
    target: { teamId: "team", model: "current", projectId: "current", thinkingOptionId: "high" },
    replyMode: "quote",
    replyMentionSender: true,
    voiceMessageEnabled: true,
    answerEvaluationEnabled: true,
    autoDeleteAgent: true,
    autoArchiveDays: 4,
  });
  expect(next.target.model).toBe("new");
  expect(first.target.model).toBe("current");
});
test.each([undefined, "custom" as const])(
  "legacy/custom %s keeps its own target and defaults",
  (targetMode) => {
    expect(
      effectiveLarkCommandConfig(
        { ...config, targetMode },
        { ...botBase, target: { ...config.target, projectId: "other" }, autoDeleteAgent: true },
      ),
    ).toMatchObject({
      target: { projectId: "own" },
      replyMode: "thread",
      autoDeleteAgent: false,
      replyMentionSender: true,
    });
  },
);
test("user custom has no bot requirement, direct default, no bot evaluation", () => {
  expect(
    effectiveLarkCommandConfig(
      {
        ...config,
        botId: undefined,
        identity: { type: "user", accountId: "account" },
        answerEvaluationEnabled: true,
      },
      null,
    ),
  ).toMatchObject({
    replyMode: "direct",
    answerEvaluationEnabled: false,
    target: { projectId: "own" },
  });
  expect(() =>
    effectiveLarkCommandConfig(
      {
        ...config,
        botId: undefined,
        identity: { type: "user", accountId: "account" },
        targetMode: "inherit",
      },
      null,
    ),
  ).toThrow();
});
test("bot unknown slash still falls through old route and never matches another identity", () => {
  const event = {
    eventId: "e",
    messageId: "m",
    chatId: "chat",
    openId: "sender",
    displayName: "Sender",
    topicName: "",
    unionId: null,
    text: "@bot /c10 request",
    rootMessageId: null,
    threadId: null,
    createTime: Date.now(),
    mentions: [
      {
        key: "@bot",
        name: "bot",
        openId: "receiver",
        userId: null,
        appId: null,
        idType: "open_id",
      },
    ],
  };
  const registered = { ...config, id: "config", createdAt: "now", updatedAt: "now" };
  expect(
    routeLarkCommand("bot", event, { openId: "receiver", appId: null }, [registered]),
  ).toBeNull();
  expect(
    routeLarkCommand(
      "other",
      { ...event, text: "@bot /c1 request" },
      { openId: "receiver", appId: null },
      [registered],
    ),
  ).toBeNull();
});
