import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { LarkSubstituteModeSchema } from "@getpaseo/protocol/messages";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkSubstituteModeStore } from "./lark-substitute-mode-store.js";
import { LarkUserModeSchema } from "@getpaseo/protocol/channel/lark/user-identity";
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
