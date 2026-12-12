import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { LarkSubstituteModeSchema } from "@getpaseo/protocol/messages";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { LarkUserModeSchema } from "@getpaseo/protocol/channel/lark/user-identity";

it.each(["pending", "running", "skipped", "failed"] as const)(
  "refreshes an unsent %s task in place and keeps the final source after reopening",
  async (status) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "lark-source-refresh-"));
    try {
      const store = await LarkSubstituteTaskStore.open(home);
      const now = new Date().toISOString();
      const user = { type: "user" as const, accountId: "personal" };
      const input = {
        modeId: "mode",
        modeName: "mode",
        botId: "",
        source: "group_listener" as const,
        chatId: "123",
        chatName: null,
        messageId: "456",
        senderOpenId: "2",
        senderName: null,
        content: "...",
        rawMessage: { type: 14 },
        scheduledAt: null,
        identity: { read: user, reply: user, configUpdatedAt: now },
        refreshSource: true,
      };
      const task = await store.enqueue(input, now);
      if (status === "running") await store.markRunning(task.id, now);
      if (status === "skipped" || status === "failed")
        await store.markCompleted(task.id, status, now);
      const final = await store.enqueue({ ...input, content: "final question" }, now);
      expect(final).toMatchObject({
        id: task.id,
        status: "pending",
        content: "final question",
        agentId: null,
      });
      expect(store.list()).toHaveLength(1);
      const reopened = await LarkSubstituteTaskStore.open(home);
      expect(reopened.get(task.id)?.content).toBe("final question");
      await reopened.markCompleted(task.id, "skipped", now);
      const duplicate = await reopened.enqueue({ ...input, content: "final question" }, now);
      expect(duplicate.status).toBe("skipped");
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);
it("pins admission before delay and durably claims a send once across physical reopen", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-identity-store-"));
  try {
    const store = await LarkSubstituteTaskStore.open(home);
    const now = new Date().toISOString();
    const user = { type: "user" as const, accountId: "personal" };
    const config = LarkSubstituteModeSchema.parse({
      id: "mode",
      name: "mode",
      enabled: true,
      disclosure: {},
      botId: "",
      readIdentity: user,
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    const identity = {
      read: user,
      reply: user,
      configUpdatedAt: now,
      readAccountVersion: 1,
      replyAccountVersion: 1,
    };
    const task = await store.enqueue(
      {
        modeId: "mode",
        modeName: "mode",
        botId: "",
        source: "group_listener",
        chatId: "123",
        chatName: null,
        messageId: "456",
        senderOpenId: "2",
        senderName: null,
        content: "question",
        scheduledAt: now,
        identity,
        configurationSnapshot: config,
      },
      now,
    );
    expect(task.identity).toEqual(identity);
    config.replyIdentity = { type: "bot", botId: "other" };
    expect(store.get(task.id)?.configurationSnapshot?.replyIdentity).toBeUndefined();
    const delivery = {
      requestId: "request",
      chatId: "123",
      body: "answer",
      status: "sending" as const,
    };
    const claims = await Promise.all([
      store.beginIdentityDelivery(task.id, delivery),
      store.beginIdentityDelivery(task.id, delivery),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    const reopened = await LarkSubstituteTaskStore.open(home);
    expect(reopened.get(task.id)?.identityDelivery).toEqual({ ...delivery, status: "unknown" });
    expect(await reopened.beginIdentityDelivery(task.id, delivery)).toBeNull();
    expect(await reopened.resetFailedForRetry([task.id], now)).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

async function sourceFixture() {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-source-guard-"));
  const store = await LarkSubstituteTaskStore.open(home);
  const now = new Date().toISOString();
  const user = { type: "user" as const, accountId: "personal" };
  const input = {
    modeId: "mode",
    modeName: "mode",
    botId: "",
    source: "group_listener" as const,
    chatId: "123",
    chatName: null,
    messageId: "456",
    senderOpenId: "2",
    senderName: null,
    content: "old",
    rawMessage: { type: 14, paseoSourceRevision: 999 },
    scheduledAt: null,
    identity: { read: user, reply: user, configUpdatedAt: now },
    refreshSource: true,
  };
  const task = await store.enqueue(input, now);
  return { home, store, now, input, task };
}

it.each(["review", "sending", "sent", "unknown", "discarded"] as const)(
  "never refreshes or requeues a task with %s identity delivery",
  async (status) => {
    const { home, store, now, input, task } = await sourceFixture();
    try {
      await store.beginIdentityDelivery(task.id, {
        requestId: "delivery",
        chatId: "123",
        body: "answer",
        status,
      });
      const updated = await store.enqueue({ ...input, content: "new" }, now);
      expect(updated.content).toBe("old");
      expect(updated.identityDelivery?.status).toBe(status);
      expect(store.list()).toHaveLength(1);
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  },
);

it("blocks old claims, attachment, completion, and delivery even when content returns to its old value", async () => {
  const { home, store, now, input, task } = await sourceFixture();
  try {
    expect(task.rawMessage?.paseoSourceRevision).toBe(0);
    await store.markRunning(task.id, now);
    await store.attachAgent(task.id, "old-agent", now);
    await store.enqueue({ ...input, content: "new" }, now);
    const current = await store.enqueue(input, now);
    expect(current.rawMessage?.paseoSourceRevision).toBe(2);
    expect(store.isCurrentSource(task)).toBe(false);
    expect(
      await store.markRunning(task.id, now, { onlyIfPending: true, expectedSource: task }),
    ).toBeNull();
    expect(await store.attachAgent(task.id, "old-agent", now, task)).toBeNull();
    expect(await store.markCompleted(task.id, "skipped", now, null, null, task)).toBeNull();
    const delivery = {
      requestId: "old",
      chatId: "123",
      body: "old answer",
      status: "sending" as const,
    };
    expect(await store.beginIdentityDelivery(task.id, delivery, task)).toBeNull();
    expect(store.get(task.id)).toMatchObject({ status: "pending", agentId: null });
    expect(
      await store.beginIdentityDelivery(task.id, { ...delivery, requestId: "new" }, current),
    ).not.toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("does not refresh another authority, sender, chat, completed task, or legacy delivery", async () => {
  const { home, store, now, input, task } = await sourceFixture();
  try {
    for (const patch of [
      { chatId: "other" },
      { senderOpenId: "other" },
      { refreshSource: false },
      { identity: { ...input.identity, configUpdatedAt: "different" } },
    ])
      expect((await store.enqueue({ ...input, ...patch, content: "new" }, now)).content).toBe(
        "old",
      );
    await store.markCompleted(task.id, "completed", now);
    expect((await store.enqueue({ ...input, content: "new" }, now)).content).toBe("old");
    await store.updateReply(task.id, ["completed"], {
      status: "review",
      delivery: { requestId: "legacy", body: "answer", messageId: null },
    });
    expect((await store.enqueue({ ...input, content: "new" }, now)).content).toBe("old");
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});

it("invalidates an unsent task if the changed final card fails its rule", async () => {
  const { home, store, now, input, task } = await sourceFixture();
  try {
    await store.markRunning(task.id, now);
    const updated = await store.enqueue(
      { ...input, content: "unmatched final" },
      now,
      "rule rejected",
    );
    expect(updated).toMatchObject({
      id: task.id,
      content: "unmatched final",
      status: "skipped",
      error: "rule rejected",
      agentId: null,
    });
    expect(await store.markCompleted(task.id, "completed", now, null, null, task)).toBeNull();
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
it("compares pinned identity values independently of property insertion order", async () => {
  const { home, store, now, input, task } = await sourceFixture();
  try {
    const identity = {
      configUpdatedAt: now,
      reply: input.identity.reply,
      read: input.identity.read,
    };
    const final = await store.enqueue({ ...input, identity, content: "final" }, now);
    expect(final).toMatchObject({ id: task.id, content: "final", status: "pending" });
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
it("migrates personal configurations once with stable IDs and review, leaving later shared edits untouched", async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), "lark-migration-"));
  try {
    const store = await LarkSubstituteModeStore.open(home);
    const now = new Date().toISOString();
    const legacy = LarkUserModeSchema.parse({
      id: "old",
      revision: 1,
      identityType: "user",
      accountId: "account",
      name: "old",
      enabled: true,
      listenScope: "private",
      contextMessages: 3,
      target: { kind: "workspace", provider: "claude", cwd: home, workspaceId: null },
      createdAt: now,
      updatedAt: now,
    });
    await store.migratePersonalModes([legacy]);
    expect(store.get("old")).toMatchObject({
      botId: "",
      readIdentity: { type: "user", accountId: "account" },
      triggerPrefix: "",
      messageAllowTree: {
        type: "leaf",
        scope: "message",
        rule: { type: "python", script: 'result = message_text.strip().startswith("/ai")' },
      },
      sendMode: "review",
      delaySeconds: 0,
      messageContext: {
        privatePreviousMessageCount: 3,
        groupPreviousMessageCount: 3,
        groupFollowingMessageCount: 0,
      },
    });
    expect(store.isPersonalModeMigrated("old")).toBe(true);
    await store.delete("old");
    const reopened = await LarkSubstituteModeStore.open(home);
    await reopened.migratePersonalModes([legacy]);
    expect(reopened.get("old")).toBeNull();
    expect(reopened.isPersonalModeMigrated("old")).toBe(true);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
