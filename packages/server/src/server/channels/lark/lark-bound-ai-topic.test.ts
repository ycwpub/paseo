import { describe, expect, it } from "vitest";
import {
  boundAiTopicRootId,
  checkBoundAiOwner,
  parseBoundAiCommand,
} from "./lark-bound-ai-topic.js";
import type { LarkTopicOwner } from "./lark-task-topic-claims.js";

describe("parseBoundAiCommand", () => {
  it("parses /ai with continuation text case-insensitively", () => {
    expect(parseBoundAiCommand("/ai 继续讨论方案")).toBe("继续讨论方案");
    expect(parseBoundAiCommand("/AI   多空格 正文 ")).toBe("多空格 正文");
    expect(parseBoundAiCommand("  /ai\t带制表符")).toBe("带制表符");
  });

  it("returns empty string for bare /ai", () => {
    expect(parseBoundAiCommand("/ai")).toBe("");
    expect(parseBoundAiCommand("/ai   ")).toBe("");
  });

  it("rejects look-alike commands and other slash commands", () => {
    expect(parseBoundAiCommand("/aixxx 不要误判")).toBeNull();
    expect(parseBoundAiCommand("/air")).toBeNull();
    expect(parseBoundAiCommand("/help")).toBeNull();
    expect(parseBoundAiCommand("ai 没有斜杠")).toBeNull();
    expect(parseBoundAiCommand("普通文本")).toBeNull();
  });
});

describe("boundAiTopicRootId", () => {
  it("prefers raw root fields with the same precedence as task topic owners", () => {
    expect(
      boundAiTopicRootId({
        messageId: "m",
        rootId: "decoded-root",
        threadId: "decoded-thread",
        raw: { rootId: "raw-root" },
      }),
    ).toBe("raw-root");
    expect(
      boundAiTopicRootId({
        messageId: "m",
        rootId: "",
        threadId: "",
        raw: { root_id: "snake-root" },
      }),
    ).toBe("snake-root");
    expect(
      boundAiTopicRootId({
        messageId: "m",
        rootId: "",
        threadId: "",
        raw: { threadId: "thread-only" },
      }),
    ).toBe("thread-only");
  });

  it("falls back to decoded fields and then the message id", () => {
    expect(boundAiTopicRootId({ messageId: "m1", rootId: "r", threadId: "t" })).toBe("r");
    expect(boundAiTopicRootId({ messageId: "m2", rootId: "", threadId: "t2" })).toBe("t2");
    expect(boundAiTopicRootId({ messageId: "m3", rootId: "", threadId: "" })).toBe("m3");
  });
});

describe("checkBoundAiOwner", () => {
  const owner: LarkTopicOwner = {
    kind: "substitute",
    taskId: "task-1",
    accountId: "user-1",
    chatId: "chat-1",
    rootId: "root-1",
    messageId: "msg-1",
  };
  const task = {
    id: "task-1",
    agentId: "agent-1",
    chatId: "chat-1",
    identity: { read: { type: "user" as const, accountId: "user-1" } },
  };

  it("accepts a matching user-identity binding with an agent", () => {
    expect(
      checkBoundAiOwner({ accountId: "user-1", chatId: "chat-1", rootId: "root-1", owner, task }),
    ).toEqual({ ok: true, agentId: "agent-1" });
  });

  it("rejects account/chat/root mismatch", () => {
    expect(
      checkBoundAiOwner({ accountId: "other", chatId: "chat-1", rootId: "root-1", owner, task }),
    ).toMatchObject({ ok: false, reason: "owner-mismatch" });
    expect(
      checkBoundAiOwner({ accountId: "user-1", chatId: "other", rootId: "root-1", owner, task }),
    ).toMatchObject({ ok: false, reason: "owner-mismatch" });
    expect(
      checkBoundAiOwner({ accountId: "user-1", chatId: "chat-1", rootId: "other", owner, task }),
    ).toMatchObject({ ok: false, reason: "owner-mismatch" });
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner: null,
        task,
      }),
    ).toMatchObject({ ok: false, reason: "owner-mismatch" });
  });

  it("rejects missing or inconsistent tasks", () => {
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner,
        task: null,
      }),
    ).toMatchObject({ ok: false, reason: "task-missing" });
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner,
        task: { ...task, id: "other" },
      }),
    ).toMatchObject({ ok: false, reason: "task-missing" });
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner,
        task: { ...task, chatId: "other" },
      }),
    ).toMatchObject({ ok: false, reason: "task-mismatch" });
  });

  it("rejects non-user read identity, account mismatch, or missing agent", () => {
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner,
        task: { ...task, identity: { read: { type: "bot", accountId: "bot-1" } } },
      }),
    ).toMatchObject({ ok: false, reason: "task-mismatch" });
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner,
        task: { ...task, identity: { read: { type: "user", accountId: "user-2" } } },
      }),
    ).toMatchObject({ ok: false, reason: "task-mismatch" });
    expect(
      checkBoundAiOwner({
        accountId: "user-1",
        chatId: "chat-1",
        rootId: "root-1",
        owner,
        task: { ...task, agentId: null },
      }),
    ).toMatchObject({ ok: false, reason: "agent-missing" });
  });
});
