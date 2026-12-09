import { mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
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
});
