import { describe, expect, it } from "vitest";
import {
  buildTaskIdentityInput,
  switchTaskIdentity,
  taskIdentityFormFields,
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
  it("uses the legacy reader when only a separate reply identity was stored", () => {
    expect(buildTaskIdentityInput({ botId: "bot-a", replyIdentity: user })).toMatchObject({
      readIdentity: bot,
      replyIdentity: bot,
    });
  });
  it("restores each reader's rules without losing business settings", () => {
    const original = {
      botId: "bot-a",
      audienceAllowTree: tree,
      provider: "codex",
      readIdentity: bot,
      listenChats: ["oc-old"],
    };
    const switched = switchTaskIdentity(original, user);
    expect(switched).toMatchObject({
      readIdentity: user,
      replyIdentity: user,
      audienceAllowTree: null,
      provider: "codex",
      listenChats: [],
    });
    const restored = switchTaskIdentity(switched, bot);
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
  it("switches both identities even when a legacy sender differs", () => {
    expect(
      switchTaskIdentity(
        { botId: "bot-a", readIdentity: bot, replyIdentity: { type: "bot", botId: "bot-b" } },
        user,
      ).replyIdentity,
    ).toEqual(user);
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
    const restored = switchTaskIdentity(switchTaskIdentity(original, user), bot);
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
    const away = switchTaskIdentity(original, user);
    const restored = switchTaskIdentity(away, bot);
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
  it("aligns legacy identities on open and save and drops cross-account mappings", () => {
    const legacy = {
      botId: "bot-a",
      readIdentity: bot,
      replyIdentity: user,
      replyChatBindings: [{ sourceChatId: "oc-a", destinationChatId: "123" }],
    };
    expect(taskIdentityFormFields(legacy)).toMatchObject({
      readIdentity: bot,
      replyIdentity: bot,
      replyChatBindings: [],
    });
    expect(buildTaskIdentityInput(legacy)).toMatchObject({
      readIdentity: bot,
      replyIdentity: bot,
      replyChatBindings: [],
    });
    expect(switchTaskIdentity(legacy, bot)).toMatchObject({
      readIdentity: bot,
      replyIdentity: bot,
      replyChatBindings: [],
    });
  });
  it("preserves valid same-account mappings and filters cached cross-account mappings", () => {
    const valid = { sourceChatId: "oc-a", destinationChatId: "oc-b" };
    const stale = { ...valid, replyIdentity: user };
    const normalized = taskIdentityFormFields({
      readIdentity: bot,
      replyIdentity: bot,
      replyChatBindings: [valid, stale],
      identityBindings: [{ identity: bot, replyChatBindings: [valid, stale] }],
    });
    expect(normalized.replyChatBindings).toEqual([
      { ...valid, readIdentity: bot, replyIdentity: bot },
    ]);
    expect(normalized.identityBindings?.[0].replyChatBindings).toEqual(
      normalized.replyChatBindings,
    );
    expect(
      buildTaskIdentityInput({
        botId: "bot-a",
        readIdentity: bot,
        replyIdentity: bot,
        replyChatBindings: [valid],
      }).replyIdentity,
    ).toEqual(bot);
  });
  it("does not mutate the original mixed configuration while aligning it", () => {
    const original = {
      botId: "bot-a",
      readIdentity: bot,
      replyIdentity: user,
      replyChatBindings: [{ sourceChatId: "oc-a", destinationChatId: "123" }],
    };
    const snapshot = JSON.stringify(original);
    buildTaskIdentityInput(original);
    switchTaskIdentity(original, user);
    expect(JSON.stringify(original)).toBe(snapshot);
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
