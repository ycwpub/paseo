import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";

async function createStore() {
  return await LarkSubstituteTaskStore.open(mkdtempSync(path.join(os.tmpdir(), "paseo-sub-task-")));
}

const input = {
  modeId: "mode_1",
  modeName: "测试替身",
  botId: "bot_1",
  source: "group_listener" as const,
  chatId: "oc_chat",
  chatName: "研发群",
  messageId: "om_1",
  senderOpenId: "ou_user",
  senderName: "张三",
  content: "第一个问题",
  scheduledAt: "2026-09-07T06:10:00.000Z",
};

describe("LarkSubstituteTaskStore", () => {
  it.each([
    ["outer Base64", "CgMxKzE=", { text: "1+1" }],
    [
      "nested Base64",
      JSON.stringify({
        text: "1+1",
        image: { tag: 2, property: { encoding: "base64", data: "EgppbWdfdjNfa2V5OIAFQOAD" } },
      }),
      {
        text: "1+1",
        image: { tag: 2, property: { token: "img_v3_key", originWidth: 640, originHeight: 480 } },
      },
    ],
  ])(
    "preconverts retained %s on load without requeueing or changing delivery",
    async (_name, content, expected) => {
      const home = mkdtempSync(path.join(os.tmpdir(), "paseo-content-conversion-"));
      const store = await LarkSubstituteTaskStore.open(home);
      const task = await store.enqueue(
        { ...input, content: "1+1", rawMessage: { type: 4, content, id: "source" } },
        "2026-09-07T06:00:00.000Z",
      );
      await store.markCompleted(task.id, "completed", "2026-09-07T06:01:00.000Z");
      const before = store.get(task.id)!;
      const reopened = await LarkSubstituteTaskStore.open(home);
      const converted = reopened.get(task.id)!;
      expect(JSON.parse(String(converted.rawMessage?.content))).toEqual(expected);
      expect({ ...converted, rawMessage: before.rawMessage }).toEqual(before);
      const saved = JSON.parse(
        readFileSync(path.join(home, "channels/lark-substitute-tasks.json"), "utf8"),
      );
      expect(saved.tasks[0].rawMessage.content).toBe(converted.rawMessage?.content);
      expect((await LarkSubstituteTaskStore.open(home)).get(task.id)).toEqual(converted);
    },
  );

  it("reads detached Agent metadata without serializing messages and follows persisted lifecycle changes", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-metadata-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const now = "2026-09-07T06:00:00.000Z";
    const first = await store.enqueue(
      { ...input, rawMessage: { content: "large card".repeat(1000) } },
      now,
    );
    await store.attachAgent(first.id, "agent-1", now);
    await store.markCompleted(first.id, "failed", now);
    const second = await store.enqueue({ ...input, messageId: "om_second" }, now);
    await store.attachAgent(second.id, "agent-1", now);
    await store.markCompleted(second.id, "completed", "2026-09-07T06:01:00.000Z");
    const file = path.join(home, "channels/lark-substitute-tasks.json");
    const payload = JSON.parse(readFileSync(file, "utf8"));
    payload.tasks.push({ ...payload.tasks[0], id: "hidden", hidden: true });
    payload.tasks.push({ ...payload.tasks[0], id: "other", agentId: "agent-other" });
    writeFileSync(file, JSON.stringify(payload));
    const reopened = await LarkSubstituteTaskStore.open(home);
    const expected = reopened
      .list()
      .filter((task) => task.agentId === "agent-1")
      .map(({ agentId, modeId, status, updatedAt }) => ({ agentId, modeId, status, updatedAt }));
    const serialize = vi.spyOn(JSON, "stringify");
    let metadata;
    try {
      metadata = reopened.listAgentMetadata("agent-1");
      expect(serialize).not.toHaveBeenCalled();
      expect(metadata).toEqual(expected);
      expect(reopened.listAgentMetadata("missing")).toEqual([]);
    } finally {
      serialize.mockRestore();
    }
    metadata![0]!.status = "failed";
    expect(reopened.listAgentMetadata("agent-1")[0]?.status).toBe("completed");
    await reopened.resetFailedForRetry([first.id], now);
    expect(reopened.listAgentMetadata("agent-1")).toHaveLength(1);
    await reopened.deleteMany([second.id]);
    expect(reopened.listAgentMetadata("agent-1")).toEqual([]);
  });

  it("promotes a recording-only message when it becomes eligible", async () => {
    const store = await createStore();
    const recorded = await store.enqueue(input, "2026-09-07T06:00:00.000Z", "rule rejected");
    expect(store.isRecordingOnly(recorded.id)).toBe(true);
    const promoted = await store.enqueue(input, "2026-09-07T06:01:00.000Z");
    expect(promoted).toMatchObject({ id: recorded.id, status: "pending", error: null });
    expect(store.isRecordingOnly(recorded.id)).toBe(false);
    expect(store.list()).toEqual([promoted]);
  });

  it("detects identity delivery echoes without cloning or serializing tasks", async () => {
    const store = await createStore();
    const now = "2026-09-07T06:00:00.000Z";
    const identity = {
      read: { type: "user" as const, accountId: "acc-1" },
      reply: { type: "user" as const, accountId: "acc-1" },
      configUpdatedAt: now,
    };
    const task = await store.enqueue({ ...input, identity }, now);
    await store.beginIdentityDelivery(task.id, {
      requestId: "req-1",
      chatId: "oc_private",
      body: "reply",
      status: "sent",
      messageId: "om_reply",
    });
    const serialize = vi.spyOn(JSON, "stringify");
    try {
      expect(store.hasIdentityDeliveryMessage("acc-1", "om_reply", "")).toBe(true);
      expect(store.hasIdentityDeliveryMessage("acc-1", "", "req-1")).toBe(true);
      expect(store.hasIdentityDeliveryMessage("acc-1", "om_other", "req-other")).toBe(false);
      expect(store.hasIdentityDeliveryMessage("acc-2", "om_reply", "req-1")).toBe(false);
      expect(serialize).not.toHaveBeenCalled();
      const listed = store.list();
      expect(listed).toHaveLength(1);
      expect(listed[0]?.identityDelivery?.messageId).toBe("om_reply");
      expect(serialize).not.toHaveBeenCalled();
    } finally {
      serialize.mockRestore();
    }
  });

  it("coalesces an eligible recording-only message into another pending conversation task", async () => {
    const store = await createStore();
    const pending = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const next = { ...input, messageId: "om_next", content: "next question" };
    const recorded = await store.enqueue(next, "2026-09-07T06:01:00.000Z", "rule rejected");
    const promoted = await store.enqueue(next, "2026-09-07T06:02:00.000Z");
    expect(promoted).toMatchObject({ id: pending.id, messageId: "om_next", status: "pending" });
    expect(store.get(recorded.id)).toBeNull();
    expect(store.isRecordingOnly(promoted.id)).toBe(false);
    expect(store.list()).toEqual([promoted]);
  });

  it.each(["pending", "running", "failed", "completed", "skipped", "paused"] as const)(
    "keeps one task for repeated delivery of a %s message",
    async (status) => {
      const store = await createStore();
      const first = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
      if (status === "running") await store.markRunning(first.id, "2026-09-07T06:01:00.000Z");
      else if (status === "paused") await store.pause([first.id], "2026-09-07T06:01:00.000Z");
      else if (status !== "pending")
        await store.markCompleted(first.id, status, "2026-09-07T06:01:00.000Z", "original");
      const original = store.get(first.id);
      const repeated = await Promise.all(
        Array.from({ length: 4 }, () =>
          store.enqueue({ ...input, content: "replayed" }, "2026-09-07T06:02:00.000Z"),
        ),
      );
      expect(repeated).toEqual(Array(4).fill(original));
      expect(store.list()).toEqual([original]);
    },
  );

  it("claims a pending task only once under concurrent scan execution", async () => {
    const store = await createStore();
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const claims = await Promise.all(
      Array.from({ length: 4 }, () =>
        store.markRunning(task.id, "2026-09-07T06:01:00.000Z", { onlyIfPending: true }),
      ),
    );
    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(store.get(task.id)?.status).toBe("running");
  });

  it("writes a failure to its exact task when legacy duplicate messages exist", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-duplicate-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const old = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.markCompleted(old.id, "failed", "2026-09-07T06:01:00.000Z", "old failure");
    const file = path.join(home, "channels", "lark-substitute-tasks.json");
    const payload = JSON.parse(readFileSync(file, "utf8"));
    payload.tasks.push({ ...payload.tasks[0], id: "new-task", status: "completed" });
    writeFileSync(file, JSON.stringify(payload));
    const reopened = await LarkSubstituteTaskStore.open(home);
    await reopened.recordOperationalFailure(
      { ...input, taskId: "new-task", stage: "reply", error: "new failure" },
      "2026-09-07T06:02:00.000Z",
    );
    expect(reopened.get(old.id)?.error).toBe("old failure");
    expect(reopened.get("new-task")).toMatchObject({
      status: "failed",
      failureStage: "reply",
      error: "new failure",
    });
    await expect(
      reopened.recordOperationalFailure(
        { ...input, taskId: old.id, messageId: "wrong-message", stage: "reply", error: "wrong" },
        "2026-09-07T06:03:00.000Z",
      ),
    ).rejects.toThrow(/身份/u);
    expect(reopened.get(old.id)?.error).toBe("old failure");
  });

  it("persists hydrated source image metadata without changing task lifecycle or identity", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-image-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.markRunning(task.id, "2026-09-07T06:01:00.000Z");
    const rawMessage = { message_id: "om_1", body: { content: '{"image_key":"img_source"}' } };
    await store.updateSourceMessage(task.id, {
      messageId: "om_1",
      chatId: "oc_chat",
      content: "[图片1]",
      rawMessage,
    });
    expect(store.get(task.id)).toMatchObject({
      id: task.id,
      status: "running",
      content: "[图片1]",
      rawMessage,
    });
    expect((await LarkSubstituteTaskStore.open(home)).get(task.id)).toMatchObject({
      id: task.id,
      content: "[图片1]",
      rawMessage,
    });
    await expect(
      store.updateSourceMessage(task.id, {
        messageId: "om_other",
        chatId: "oc_chat",
        content: "Other",
        rawMessage,
      }),
    ).rejects.toThrow(/源消息/u);
    expect(store.get(task.id)?.messageId).toBe("om_1");
  });

  it("persists original message JSON across reload and replaces it when pending messages coalesce", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-raw-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const rawMessage = {
      message_id: "om_1",
      content: '{"elements":[{"value":{"result_id":123}}]}',
    };
    const task = await store.enqueue({ ...input, rawMessage }, "2026-09-07T06:00:00.000Z");
    expect((await LarkSubstituteTaskStore.open(home)).get(task.id)?.rawMessage).toEqual(rawMessage);
    const nextRaw = { message_id: "om_2", content: '{"text":"next"}' };
    expect(
      (
        await store.enqueue(
          { ...input, messageId: "om_2", rawMessage: nextRaw },
          "2026-09-07T06:01:00.000Z",
        )
      ).rawMessage,
    ).toEqual(nextRaw);
    const withoutRaw = await store.enqueue(
      { ...input, messageId: "om_3" },
      "2026-09-07T06:02:00.000Z",
    );
    expect(withoutRaw.id).toBe(task.id);
    expect(withoutRaw.rawMessage).toBeNull();
    expect((await LarkSubstituteTaskStore.open(home)).get(task.id)?.rawMessage).toBeNull();
  });

  it("retains same-message failure JSON but clears it when another failure replaces the message", async () => {
    const store = await createStore();
    const rawMessage = { message_id: "om_1", content: '{"text":"first"}' };
    const failureInput = { ...input, stage: "processing" as const, error: "failed" };
    const failure = await store.recordOperationalFailure(
      { ...failureInput, rawMessage },
      "2026-09-07T06:00:00.000Z",
    );
    expect(failure.rawMessage).toEqual(rawMessage);
    expect(
      (await store.recordOperationalFailure(failureInput, "2026-09-07T06:01:00.000Z")).rawMessage,
    ).toEqual(rawMessage);
    const replacement = await store.recordOperationalFailure(
      { ...failureInput, messageId: "om_2" },
      "2026-09-07T06:02:00.000Z",
    );
    expect(replacement.id).toBe(failure.id);
    expect(replacement.rawMessage).toBeNull();
  });

  it("persists delivery identity with the task and removes it when the task is deleted", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-authority-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.bindDeliveryAuthority(task.id, task.messageId, { appId: "app-a", openId: "ou-a" });
    const restarted = await LarkSubstituteTaskStore.open(home);
    expect(restarted.getDeliveryAuthority(task.id)).toEqual({ appId: "app-a", openId: "ou-a" });
    await restarted.deleteMany([task.id]);
    expect(restarted.getDeliveryAuthority(task.id)).toBeNull();
    expect((await LarkSubstituteTaskStore.open(home)).getDeliveryAuthority(task.id)).toBeNull();
  });

  it("never applies an earlier message's delivery identity to a coalesced replacement", async () => {
    const store = await createStore();
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.bindDeliveryAuthority(task.id, task.messageId, { appId: "app-a", openId: "ou-a" });
    await store.enqueue({ ...input, messageId: "om_2" }, "2026-09-07T06:01:00.000Z");
    expect(store.getDeliveryAuthority(task.id)).toBeNull();
    await expect(
      store.bindDeliveryAuthority(task.id, "om_1", { appId: "app-a", openId: "ou-a" }),
    ).rejects.toThrow();
    await store.bindDeliveryAuthority(task.id, "om_2", { appId: "app-a", openId: "ou-b" });
    expect(store.getDeliveryAuthority(task.id)?.openId).toBe("ou-b");
  });

  it("keeps the existing restart failure behavior for delayed live private tasks", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-private-restart-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.bindDeliveryAuthority(task.id, task.messageId, {
      appId: "app-a",
      openId: "ou-a",
      chatType: "p2p",
    });
    expect((await LarkSubstituteTaskStore.open(home)).get(task.id)?.status).toBe("failed");
  });
  it("retains delayed group listener tasks across restart without resetting the deadline", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-pending-restart-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const restarted = await LarkSubstituteTaskStore.open(home);
    expect(restarted.get(task.id)).toMatchObject({
      status: "pending",
      scheduledAt: input.scheduledAt,
      agentId: null,
    });
    const persisted = JSON.parse(
      readFileSync(path.join(home, "channels/lark-substitute-tasks.json"), "utf8"),
    );
    expect(persisted.tasks[0].status).toBe("pending");
  });
  it("updates the pending task when a newer matched message arrives in the same group", async () => {
    const store = await createStore();
    const first = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const updated = await store.enqueue(
      { ...input, messageId: "om_2", content: "最新问题" },
      "2026-09-07T06:01:00.000Z",
    );

    expect(updated.id).toBe(first.id);
    expect(store.list()).toHaveLength(1);
    expect(updated).toMatchObject({ messageId: "om_2", content: "最新问题" });
  });

  it("pauses only pending tasks and deletes selected tasks in one operation", async () => {
    const store = await createStore();
    const pending = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const running = await store.enqueue(
      { ...input, chatId: "oc_other", messageId: "om_2" },
      "2026-09-07T06:01:00.000Z",
    );
    await store.markRunning(running.id, "2026-09-07T06:02:00.000Z");

    expect(await store.pause([pending.id, running.id], "2026-09-07T06:03:00.000Z")).toEqual([
      pending.id,
    ]);
    expect(store.get(pending.id)?.status).toBe("paused");
    expect(store.get(running.id)?.status).toBe("running");
    expect(await store.deleteMany([pending.id, running.id])).toEqual([pending.id, running.id]);
    expect(store.list()).toEqual([]);
  });

  it("pauses pending tasks when their substitute mode is updated or disabled", async () => {
    const store = await createStore();
    const first = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const second = await store.enqueue(
      { ...input, modeId: "mode_2", chatId: "oc_other", messageId: "om_2" },
      "2026-09-07T06:01:00.000Z",
    );

    expect(await store.pausePendingForMode("mode_1", "2026-09-07T06:02:00.000Z")).toEqual([
      first.id,
    ]);
    expect(store.get(first.id)?.status).toBe("paused");
    expect(store.get(second.id)?.status).toBe("pending");
  });

  it("resets only failed tasks for manual retry", async () => {
    const store = await createStore();
    const failed = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.markCompleted(
      failed.id,
      "failed",
      "2026-09-07T06:01:00.000Z",
      "读取群消息失败",
      "group_scan",
    );
    const completed = await store.enqueue(
      { ...input, chatId: "oc_other", messageId: "om_2" },
      "2026-09-07T06:02:00.000Z",
    );
    await store.markCompleted(completed.id, "completed", "2026-09-07T06:03:00.000Z");

    expect(
      await store.resetFailedForRetry([failed.id, completed.id], "2026-09-07T06:04:00.000Z"),
    ).toEqual([failed.id]);
    expect(store.get(failed.id)).toMatchObject({
      status: "pending",
      scheduledAt: null,
      startedAt: null,
      completedAt: null,
      agentId: null,
      error: null,
      failureStage: null,
      updatedAt: "2026-09-07T06:04:00.000Z",
    });
    expect(store.get(completed.id)?.status).toBe("completed");
  });

  it("records private-message scan failures as failed tasks", async () => {
    const store = await createStore();
    const task = await store.recordPrivateScanFailure(
      { modeId: "mode_1", modeName: "测试替身", botId: "bot_1" },
      "2026-09-07T06:05:00.000Z",
      "飞书用户 OAuth 缺少 im:message:readonly 权限",
    );

    expect(task).toMatchObject({
      source: "private_scan",
      status: "failed",
      failureStage: "private_scan",
      chatName: "授权用户私聊扫描",
      content: "扫描授权用户的新增私聊消息",
      error: "飞书用户 OAuth 缺少 im:message:readonly 权限",
    });

    const updated = await store.recordPrivateScanFailure(
      { modeId: "mode_1", modeName: "测试替身", botId: "bot_1" },
      "2026-09-07T06:35:00.000Z",
      "用户授权已过期，请重新授权",
    );
    expect(updated.id).toBe(task.id);
    expect(store.list()).toHaveLength(1);
    expect(updated).toMatchObject({
      updatedAt: "2026-09-07T06:35:00.000Z",
      error: "用户授权已过期，请重新授权",
    });
  });

  it("records and deduplicates operational failures while preserving message tasks", async () => {
    const store = await createStore();
    const task = await store.recordOperationalFailure(
      {
        modeId: "mode_1",
        modeName: "测试替身",
        botId: "bot_1",
        source: "group_scan",
        stage: "group_scan",
        chatId: "oc_chat",
        chatName: "研发群",
        error: "读取群消息失败",
      },
      "2026-09-07T06:05:00.000Z",
    );
    const updated = await store.recordOperationalFailure(
      {
        modeId: "mode_1",
        modeName: "测试替身",
        botId: "bot_1",
        source: "group_scan",
        stage: "group_scan",
        chatId: "oc_chat",
        chatName: "研发群",
        error: "群消息读取权限不足",
      },
      "2026-09-07T06:35:00.000Z",
    );

    expect(updated.id).toBe(task.id);
    expect(updated).toMatchObject({
      status: "failed",
      failureStage: "group_scan",
      error: "群消息读取权限不足",
    });
    expect(store.list()).toHaveLength(1);

    const messageTask = await store.enqueue(input, "2026-09-07T07:00:00.000Z");
    const failedMessageTask = await store.recordOperationalFailure(
      {
        ...input,
        stage: "listener",
        error: "监听消息处理失败",
      },
      "2026-09-07T07:01:00.000Z",
    );
    expect(failedMessageTask.id).toBe(messageTask.id);
    expect(failedMessageTask).toMatchObject({
      status: "failed",
      failureStage: "listener",
      error: "监听消息处理失败",
    });
  });

  it("marks unfinished tasks failed after a daemon restart", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-task-restart-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.markRunning(task.id, "2026-09-07T06:01:00.000Z");

    const restarted = await LarkSubstituteTaskStore.open(home);
    expect(restarted.get(task.id)).toMatchObject({
      status: "failed",
      failureStage: "processing",
      error: "Paseo daemon 重启前任务未完成",
    });
    expect(
      JSON.parse(readFileSync(path.join(home, "channels", "lark-substitute-tasks.json"), "utf8"))
        .tasks,
    ).toHaveLength(1);
  });

  it("refreshes only the snapshot target and keeps the pinned identity", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-target-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const now = "2026-09-07T06:00:00.000Z";
    const identity = {
      read: { type: "bot" as const, botId: "bot_1" },
      reply: { type: "bot" as const, botId: "bot_1" },
      configUpdatedAt: now,
    };
    const snapshot = {
      id: "mode_1",
      name: "旧名称",
      botId: "bot_1",
      enabled: true,
      readIdentity: identity.read,
      replyIdentity: identity.reply,
      disclosure: {},
      customPrompt: "旧提示词",
      target: {
        kind: "workspace" as const,
        provider: "old-provider",
        model: "old-model",
        cwd: "/old",
        workspaceId: null,
      },
      createdAt: now,
      updatedAt: now,
    };
    const task = await store.enqueue({ ...input, identity, configurationSnapshot: snapshot }, now);
    const target = {
      kind: "workspace" as const,
      provider: "new-provider",
      model: "new-model",
      cwd: "/new",
      workspaceId: null,
    };
    const modeUpdatedAt = "2026-09-07T06:04:00.000Z";
    const refreshed = await store.refreshConfigurationTarget(
      task.id,
      { target, updatedAt: modeUpdatedAt },
      "2026-09-07T06:05:00.000Z",
    );
    expect(refreshed?.identity).toEqual(identity);
    expect(refreshed?.configurationSnapshot).toMatchObject({
      name: "旧名称",
      customPrompt: "旧提示词",
      target,
    });
    expect(refreshed?.configurationSnapshot?.updatedAt).toBe(modeUpdatedAt);
    expect(refreshed?.updatedAt).toBe("2026-09-07T06:05:00.000Z");
    expect(
      (await LarkSubstituteTaskStore.open(home)).get(task.id)?.configurationSnapshot?.target,
    ).toEqual(target);
    expect(
      await store.refreshConfigurationTarget(task.id, { target, updatedAt: modeUpdatedAt }, now),
    ).not.toBeNull();
    expect(
      await store.refreshConfigurationTarget("missing", { target, updatedAt: modeUpdatedAt }, now),
    ).toBeNull();
  });

  it("notifies task change listeners on lifecycle, hide and removal transitions", async () => {
    const store = await createStore();
    const events: Array<{ taskId: string; status: string | null; hidden: boolean }> = [];
    const unsubscribe = store.onTaskChanged((event) => {
      events.push({
        taskId: event.taskId,
        status: event.task?.status ?? null,
        hidden: event.task?.hidden === true,
      });
    });

    const task = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    await store.markCompleted(task.id, "completed", "2026-09-07T06:01:00.000Z");
    await store.deleteMany([task.id]);
    unsubscribe();
    await store.enqueue({ ...input, messageId: "om_after" }, "2026-09-07T06:02:00.000Z");

    expect(events).toEqual([
      { taskId: task.id, status: "pending", hidden: false },
      { taskId: task.id, status: "completed", hidden: false },
      { taskId: task.id, status: null, hidden: false },
    ]);
  });

  it("prunes old recording-only skipped history on load while keeping active tasks", async () => {
    const home = mkdtempSync(path.join(os.tmpdir(), "paseo-sub-skipped-prune-"));
    const store = await LarkSubstituteTaskStore.open(home);
    const active = await store.enqueue(input, "2026-09-07T06:00:00.000Z");
    const base = Date.parse("2026-09-07T06:00:00.000Z");
    const skipped = Array.from({ length: 205 }, (_, index) => ({
      ...active,
      id: `skipped-${index}`,
      messageId: `om_skipped_${index}`,
      status: "skipped" as const,
      recordingOnly: true,
      updatedAt: new Date(base + (index + 1) * 1000).toISOString(),
    }));
    const file = path.join(home, "channels/lark-substitute-tasks.json");
    writeFileSync(
      file,
      JSON.stringify({ version: 1, tasks: [active, ...skipped], deliveryAuthorities: {} }),
    );

    const reopened = await LarkSubstituteTaskStore.open(home);
    const tasks = reopened.list();
    expect(tasks.some((task) => task.id === active.id)).toBe(true);
    expect(tasks.filter((task) => task.recordingOnly)).toHaveLength(200);
    expect(tasks.some((task) => task.id === "skipped-0")).toBe(false);
    expect(tasks.some((task) => task.id === "skipped-204")).toBe(true);
    expect(JSON.parse(readFileSync(file, "utf8")).tasks).toHaveLength(201);
  });
});
