import { describe, expect, it } from "vitest";
import {
  buildTaskIdentityInput,
  switchTaskReadIdentity,
  taskFormIdentities,
} from "./lark-task-identity-form";
import type { LarkRuleTree } from "@getpaseo/protocol/messages";

describe("task identity form", () => {
  const bot = { type: "bot" as const, botId: "bot-a" };
  const user = { type: "user" as const, accountId: "account-a" };
  const tree: LarkRuleTree = {
    id: "root",
    type: "leaf",
    scope: "conversation",
    rule: { id: "rule", type: "group", chatId: "oc-old", groupId: null, name: null },
  };
  it("defaults to the existing bot for both authorities", () => {
    expect(taskFormIdentities({ botId: "bot-a" })).toEqual({ read: bot, reply: bot });
  });
  it("restores each reader's rules without losing business settings", () => {
    const original = {
      botId: "bot-a",
      audienceAllowTree: tree,
      provider: "codex",
      readIdentity: bot,
      listenChats: ["oc-old"],
    };
    const switched = switchTaskReadIdentity(original, user);
    expect(switched).toMatchObject({
      readIdentity: user,
      replyIdentity: user,
      audienceAllowTree: null,
      provider: "codex",
      listenChats: [],
    });
    const restored = switchTaskReadIdentity(switched, bot);
    expect(restored).toMatchObject({
      audienceAllowTree: {
        type: "and",
        children: [
          tree,
          {
            scope: "conversation",
            rule: { type: "python", script: 'result = value in ["oc-old"]' },
          },
        ],
      },
      listenChats: [],
    });
  });
  it("preserves an independently selected sender when the reader changes", () => {
    expect(
      switchTaskReadIdentity(
        { botId: "bot-a", readIdentity: bot, replyIdentity: { type: "bot", botId: "bot-b" } },
        user,
      ).replyIdentity,
    ).toEqual({ type: "bot", botId: "bot-b" });
  });
  it("preserves effective legacy lists on a reader round trip", () => {
    const original = {
      botId: "bot-a",
      audienceAllowRuleGroups: [
        {
          id: "legacy",
          conversationRules: [
            { id: "rule", type: "group" as const, chatId: "oc-old", groupId: null, name: null },
          ],
          userRules: [],
        },
      ],
    };
    const restored = switchTaskReadIdentity(switchTaskReadIdentity(original, user), bot);
    expect(JSON.stringify(restored.audienceAllowTree)).toContain("oc-old");
  });
  it("does not restore a mapping pinned to another sender", () => {
    const otherBot = { type: "bot" as const, botId: "bot-b" };
    const original = {
      botId: "bot-a",
      readIdentity: bot,
      replyIdentity: otherBot,
      replyChatBindings: [{ sourceChatId: "oc-old", destinationChatId: "oc-other" }],
    };
    const away = switchTaskReadIdentity(original, user);
    const restored = switchTaskReadIdentity({ ...away, replyIdentity: bot }, bot);
    expect(restored.replyChatBindings).toEqual([]);
    expect(() => buildTaskIdentityInput(restored)).not.toThrow();
  });
  it("rejects personal open IDs and CardKit rather than falling back", () => {
    expect(() =>
      buildTaskIdentityInput({ botId: "", readIdentity: user, audienceAllowTree: tree }),
    ).toThrow("数字 ID");
    expect(() =>
      buildTaskIdentityInput({ botId: "", readIdentity: user, answerEvaluationEnabled: true }),
    ).toThrow("CardKit");
  });
  it("requires valid explicit cross-account destination mapping", () => {
    expect(() =>
      buildTaskIdentityInput({ botId: "bot-a", readIdentity: bot, replyIdentity: user }),
    ).toThrow("映射");
    expect(() =>
      buildTaskIdentityInput({
        botId: "bot-a",
        readIdentity: bot,
        replyIdentity: user,
        replyChatBindings: [{ sourceChatId: "oc-a", destinationChatId: "oc-b" }],
      }),
    ).toThrow("数字 ID");
    expect(
      buildTaskIdentityInput({
        botId: "bot-a",
        readIdentity: bot,
        replyIdentity: user,
        replyChatBindings: [{ sourceChatId: "oc-a", destinationChatId: "123" }],
      }).replyIdentity,
    ).toEqual(user);
  });
  it("accepts empty prefix and preserves legacy input on old hosts", () => {
    expect(
      buildTaskIdentityInput({ botId: "", readIdentity: user, triggerPrefix: "" }).triggerPrefix,
    ).toBe("");
    expect(buildTaskIdentityInput({ botId: "bot-a" }, false)).toEqual({});
    expect(() => buildTaskIdentityInput({ botId: "", readIdentity: user }, false)).toThrow(
      "更新宿主",
    );
  });
});
