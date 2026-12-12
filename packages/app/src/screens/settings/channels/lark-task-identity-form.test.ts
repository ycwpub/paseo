import { describe, expect, it } from "vitest";
import {
  buildTaskIdentityInput,
  switchTaskIdentity,
  switchTaskReplyIdentity,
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
  it("preserves user reads and bot replies only for substitute forms", () => {
    const input = {
      botId: "bot-a",
      readIdentity: user,
      replyIdentity: bot,
      answerEvaluationEnabled: true,
      replyChatBindings: [{ sourceChatId: "123", destinationChatId: "oc-answer" }],
    };
    expect(taskFormIdentities(input, true)).toEqual({ read: user, reply: bot });
    expect(switchTaskIdentity(input, user, true)).toMatchObject({ replyIdentity: bot });
    expect(buildTaskIdentityInput(input, true, true)).toMatchObject({
      readIdentity: user,
      replyIdentity: bot,
      replyChatBindings: [
        {
          sourceChatId: "123",
          destinationChatId: "oc-answer",
          readIdentity: user,
          replyIdentity: bot,
        },
      ],
    });
    expect(taskIdentityFormFields(input).replyIdentity).toEqual(user);
  });
  it("changing only the substitute sender retains rules and clears old pair mappings", () => {
    const personalTree: LarkRuleTree = {
      ...tree,
      rule: { id: "r", type: "group", chatId: "123", groupId: null, name: null },
    };
    const original = {
      botId: "bot-a",
      readIdentity: user,
      replyIdentity: user,
      audienceAllowTree: personalTree,
      replyChatBindings: [{ sourceChatId: "123", destinationChatId: "456" }],
      identityBindings: [
        { identity: user, replyChatBindings: [{ sourceChatId: "123", destinationChatId: "456" }] },
      ],
    };
    expect(switchTaskReplyIdentity(original, bot)).toMatchObject({
      botId: "bot-a",
      readIdentity: user,
      replyIdentity: bot,
      audienceAllowTree: personalTree,
      replyChatBindings: [],
      identityBindings: [{ identity: user, replyChatBindings: [] }],
    });
    expect(original.replyChatBindings).toHaveLength(1);
    expect(() => switchTaskReplyIdentity({ ...original, readIdentity: bot }, user)).toThrow(
      "同一身份",
    );
    expect(() => switchTaskReplyIdentity(original, { type: "user", accountId: "other" })).toThrow(
      "同一身份",
    );
  });
  it("requires explicit bot destinations for substitute mixed identities", () => {
    const input = { botId: "bot-a", readIdentity: user, replyIdentity: bot };
    expect(() => buildTaskIdentityInput(input, true, true)).toThrow("回答会话映射");
    expect(() =>
      buildTaskIdentityInput(
        { ...input, replyChatBindings: [{ sourceChatId: "123", destinationChatId: "456" }] },
        true,
        true,
      ),
    ).toThrow("机器人回答会话");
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
