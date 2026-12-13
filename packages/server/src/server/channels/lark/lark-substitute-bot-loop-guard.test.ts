import { describe, expect, test } from "vitest";
import type { NormalizedLarkMessageEvent } from "./lark-message-format.js";
import {
  isLarkMessageFromCurrentBot,
  LarkSubstituteBotLoopGuard,
  MAX_LARK_SUBSTITUTE_BOT_REPLIES,
} from "./lark-substitute-bot-loop-guard.js";

function event(overrides: Partial<NormalizedLarkMessageEvent> = {}): NormalizedLarkMessageEvent {
  return {
    eventId: "evt-1",
    messageId: "om-1",
    chatId: "oc-1",
    chatType: "group",
    threadId: "omt-1",
    rootMessageId: "om-root",
    openId: "ou-other-bot",
    unionId: null,
    senderAppId: "cli_other",
    senderType: "bot",
    displayName: "其他机器人",
    topicName: "机器人协作",
    text: "@替身用户 请回答",
    createTime: 1,
    mentions: [],
    ...overrides,
  };
}

describe("LarkSubstituteBotLoopGuard", () => {
  test.each(["user", "bot"])(
    "caps consecutive private %s messages without a topic",
    (senderType) => {
      const guard = new LarkSubstituteBotLoopGuard();
      for (let index = 1; index <= 3; index++) {
        expect(
          guard.claimBotReply(
            event({
              chatType: "p2p",
              senderType,
              senderAppId: null,
              rootMessageId: null,
              threadId: null,
              messageId: `message-${index}`,
            }),
            index,
            { maxReplies: 2 },
          ),
        ).toMatchObject({ allowed: index <= 2, count: Math.min(index, 2) });
      }
    },
  );

  test("shares the budget when a peer switches between bot and user sender types", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const options = { maxReplies: 1 };
    expect(guard.claimBotReply(event(), 1, options).allowed).toBe(true);
    expect(
      guard.claimBotReply(
        event({ senderType: "user", senderAppId: null, messageId: "hidden-robot" }),
        2,
        options,
      ).allowed,
    ).toBe(false);
  });

  test("private replies share a budget even when each message has a new root", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const options = { maxReplies: 1 };
    expect(guard.claimBotReply(event({ chatType: "p2p" }), 1, options).allowed).toBe(true);
    expect(
      guard.claimBotReply(
        event({
          chatType: "p2p",
          messageId: "next-private",
          rootMessageId: "new-root",
          threadId: "new-thread",
        }),
        2,
        options,
      ).allowed,
    ).toBe(false);
  });

  test("recognizes messages sent by the current bot using open_id or app_id", () => {
    const currentBot = { openId: "ou_current", appId: "cli_current" };
    expect(
      isLarkMessageFromCurrentBot(
        event({ openId: "ou_current", senderAppId: null }),
        currentBot,
        null,
      ),
    ).toBe(true);
    expect(
      isLarkMessageFromCurrentBot(
        event({ openId: "ou_other", senderAppId: "cli_current" }),
        currentBot,
        null,
      ),
    ).toBe(true);
    expect(isLarkMessageFromCurrentBot(event(), currentBot, null)).toBe(false);
  });

  test("allows at most ten bot reply attempts in one message chain by default", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    expect(MAX_LARK_SUBSTITUTE_BOT_REPLIES).toBe(10);
    for (let count = 1; count <= MAX_LARK_SUBSTITUTE_BOT_REPLIES; count += 1) {
      expect(guard.claimBotReply(event({ messageId: `om-${count}` }), count)).toEqual({
        allowed: true,
        count,
        maxReplies: MAX_LARK_SUBSTITUTE_BOT_REPLIES,
      });
    }
    expect(
      guard.claimBotReply(event({ messageId: "om-11" }), MAX_LARK_SUBSTITUTE_BOT_REPLIES + 1),
    ).toEqual({
      allowed: false,
      count: MAX_LARK_SUBSTITUTE_BOT_REPLIES,
      maxReplies: MAX_LARK_SUBSTITUTE_BOT_REPLIES,
    });
  });

  test("does not reset the existing reply chain after a human message", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    for (let count = 0; count < MAX_LARK_SUBSTITUTE_BOT_REPLIES; count += 1) {
      guard.claimBotReply(event({ messageId: `exhaust-${count}` }), count);
    }
    guard.claimBotReply(
      event({
        messageId: "human-new",
        senderType: "user",
        senderAppId: null,
        openId: "ou_user",
        createTime: 20,
      }),
      10,
    );
    expect(guard.claimBotReply(event(), 10)).toMatchObject({ allowed: false, count: 10 });
  });

  test.each(["user", "bot"])("isolates ordinary %s messages in the same group", (senderType) => {
    const guard = new LarkSubstituteBotLoopGuard();
    const ordinary = { rootMessageId: null, threadId: null };
    for (let index = 0; index < 3; index++) {
      expect(
        guard.claimBotReply(
          event({ ...ordinary, senderType, messageId: `ordinary-${index}` }),
          index,
          {
            botId: "receiver-a",
            maxReplies: 1,
          },
        ),
      ).toMatchObject({ allowed: true, count: 1, maxReplies: 1 });
    }
    expect(
      guard.claimBotReply(event({ ...ordinary, senderType, messageId: "ordinary-0" }), 4, {
        botId: "receiver-a",
        maxReplies: 1,
      }),
    ).toMatchObject({ allowed: true, count: 1, maxReplies: 1 });
  });

  test.each([null, "topic-root"])(
    "shares a root message budget with replies (thread=%s)",
    (threadId) => {
      const guard = new LarkSubstituteBotLoopGuard();
      const options = { botId: "receiver-a", maxReplies: 2 };
      expect(
        guard.claimBotReply(
          event({ messageId: "topic-root", rootMessageId: null, threadId }),
          1,
          options,
        ),
      ).toMatchObject({ allowed: true, count: 1 });
      expect(
        guard.claimBotReply(
          event({ messageId: "topic-reply", rootMessageId: "topic-root" }),
          2,
          options,
        ),
      ).toMatchObject({ allowed: true, count: 2 });
      expect(
        guard.claimBotReply(
          event({ messageId: "topic-overflow", rootMessageId: "topic-root" }),
          3,
          options,
        ),
      ).toMatchObject({ allowed: false, count: 2 });
      expect(
        guard.claimBotReply(
          event({ messageId: "another-reply", rootMessageId: "another-root" }),
          4,
          options,
        ),
      ).toMatchObject({ allowed: true, count: 1 });
    },
  );

  test("isolates thread-only topics and deduplicates retries within each topic", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const options = { maxReplies: 1, claimId: "task-a" };
    const threadOnly = event({ rootMessageId: null });
    expect(guard.claimBotReply(threadOnly, 1, options)).toMatchObject({ allowed: true, count: 1 });
    expect(guard.claimBotReply(threadOnly, 2, options)).toMatchObject({ allowed: true, count: 1 });
    expect(
      guard.claimBotReply({ ...threadOnly, messageId: "overflow" }, 3, {
        ...options,
        claimId: "task-b",
      }),
    ).toMatchObject({ allowed: false, count: 1 });
    expect(guard.claimBotReply({ ...threadOnly, threadId: "omt-other" }, 4, options)).toMatchObject(
      { allowed: true, count: 1 },
    );
  });

  test("does not reset another topic when a human posts in the same chat", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const options = { maxReplies: 1 };
    guard.claimBotReply(event(), 1, options);
    for (const scope of [
      { rootMessageId: "other-root", threadId: "other-thread" },
      { rootMessageId: null, threadId: null },
    ]) {
      guard.claimBotReply(
        event({
          ...scope,
          messageId: `human-${scope.rootMessageId}`,
          senderType: "user",
          createTime: 10,
        }),
        10,
        options,
      );
      expect(
        guard.claimBotReply(event({ messageId: `blocked-${scope.rootMessageId}` }), 11, options),
      ).toMatchObject({ allowed: false, count: 1 });
    }
    guard.claimBotReply(
      event({ messageId: "human-in-topic", senderType: "user", createTime: 20 }),
      20,
      options,
    );
    expect(guard.claimBotReply(event({ messageId: "after-human" }), 21, options)).toMatchObject({
      allowed: false,
      count: 1,
    });
  });

  test("keeps bot pairs and receiving identities separate while sharing duplicate claims", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const options = { botId: "receiver-a", maxReplies: 1 };
    expect(guard.claimBotReply(event(), 1, options).allowed).toBe(true);
    expect(guard.claimBotReply(event(), 2, options)).toMatchObject({ allowed: true, count: 1 });
    expect(guard.claimBotReply(event({ messageId: "second" }), 3, options).allowed).toBe(false);
    expect(
      guard.claimBotReply(
        event({ messageId: "second", senderAppId: "cli_third", openId: "ou_third" }),
        4,
        options,
      ).allowed,
    ).toBe(true);
    expect(guard.claimBotReply(event(), 5, { botId: "receiver-b", maxReplies: 1 }).allowed).toBe(
      true,
    );
  });

  test("does not let replayed human messages reset an active bot conversation", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const human = event({ senderType: "user", messageId: "human", createTime: 100 });
    const options = { maxReplies: 1 };
    guard.claimBotReply(human, 100, options);
    guard.claimBotReply(event(), 101, options);
    guard.claimBotReply(human, 102, options);
    expect(guard.claimBotReply(event({ messageId: "second" }), 103, options).allowed).toBe(false);
    guard.claimBotReply(event({ ...human, messageId: "older", createTime: 99 }), 104, options);
    expect(guard.claimBotReply(event({ messageId: "third" }), 105, options).allowed).toBe(false);
  });

  test("stops both directions of an alternating A/B bot conversation", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    for (let index = 0; index < 4; index++) {
      const source = index % 2 === 0 ? "a" : "b";
      const receiver = source === "a" ? "b" : "a";
      expect(
        guard.claimBotReply(
          event({
            messageId: `alternating-${index}`,
            senderAppId: `cli_${source}`,
          }),
          index,
          { botId: `cli_${receiver}`, maxReplies: 2 },
        ).allowed,
      ).toBe(true);
    }
    for (const source of ["a", "b"]) {
      expect(
        guard.claimBotReply(
          event({
            messageId: `over-${source}`,
            senderAppId: `cli_${source}`,
          }),
          10,
          { botId: `cli_${source === "a" ? "b" : "a"}`, maxReplies: 2 },
        ).allowed,
      ).toBe(false);
    }
  });

  test("shares the cap across feature task claims and ignores stale humans before rejected traffic", () => {
    const guard = new LarkSubstituteBotLoopGuard();
    const options = { botId: "receiver", maxReplies: 2 };
    guard.claimBotReply(event({ createTime: 10 }), 10, { ...options, claimId: "substitute-task" });
    guard.claimBotReply(event({ createTime: 11 }), 11, { ...options, claimId: "processor-task" });
    expect(
      guard.claimBotReply(event({ messageId: "blocked", createTime: 20 }), 20, options).allowed,
    ).toBe(false);
    guard.claimBotReply(event({ messageId: "old-human", senderType: "user", createTime: 15 }), 21);
    expect(
      guard.claimBotReply(event({ messageId: "still-blocked", createTime: 22 }), 22, options)
        .allowed,
    ).toBe(false);
  });

  test("expires inactive chains and refuses new chains at capacity without evicting active ones", () => {
    const guard = new LarkSubstituteBotLoopGuard({ maxChains: 1, ttlMs: 100 });
    const options = { maxReplies: 1 };
    expect(guard.claimBotReply(event(), 0, options).allowed).toBe(true);
    expect(guard.claimBotReply(event({ chatId: "other" }), 1, options).allowed).toBe(false);
    expect(guard.claimBotReply(event({ messageId: "second" }), 2, options).allowed).toBe(false);
    expect(guard.claimBotReply(event({ chatId: "other" }), 103, options).allowed).toBe(true);
  });

  test("keeps exhausted user conversations protected while rejected messages continue", () => {
    const guard = new LarkSubstituteBotLoopGuard({ ttlMs: 100 });
    const options = { maxReplies: 1 };
    const user = event({ senderType: "user", senderAppId: null });
    expect(guard.claimBotReply(user, 0, options).allowed).toBe(true);
    for (let time = 90; time <= 450; time += 90) {
      expect(
        guard.claimBotReply({ ...user, messageId: `rejected-${time}` }, time, options),
      ).toMatchObject({ allowed: false, count: 1 });
    }
    expect(guard.claimBotReply({ ...user, messageId: "after-idle" }, 551, options)).toMatchObject({
      allowed: true,
      count: 1,
    });
  });
});
