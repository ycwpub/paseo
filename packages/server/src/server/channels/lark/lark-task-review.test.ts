import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import { LarkTaskReview } from "./lark-task-review.js";
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});
async function setup() {
  const home = await mkdtemp(path.join(os.tmpdir(), "bot-review-"));
  homes.push(home);
  const store = await LarkSubstituteTaskStore.open(home);
  const task = await store.enqueue(
    {
      modeId: "mode",
      modeName: "替身",
      botId: "bot",
      source: "group_scan",
      chatId: "chat",
      chatName: null,
      messageId: "message",
      senderOpenId: "sender",
      senderName: null,
      content: "问题",
      scheduledAt: null,
    },
    new Date().toISOString(),
  );
  await store.markRunning(task.id, new Date().toISOString());
  const context = {
    fingerprint: "f",
    appId: "app",
    openId: "owner",
    sourceChatId: "chat",
    sourceMessageId: "message",
    targetChatId: "chat",
    replyMessageId: "message",
    direct: false,
    createThread: true,
    privateSource: false,
    mentionOpenId: null,
  };
  const send = vi.fn(async () => ({ messageId: "receipt" }));
  const validate = vi.fn(async () => {});
  const review = new LarkTaskReview({ store, send, validate });
  await review.stage(task.id, "草稿", context);
  return { home, store, task, context, send, validate, review };
}
it("keeps drafts private until approval, persists edits and sends concurrent approvals once", async () => {
  const s = await setup();
  expect(s.send).not.toHaveBeenCalled();
  await s.review.act("mode", s.task.id, "save", "已编辑");
  const reopened = await LarkSubstituteTaskStore.open(s.home);
  expect(reopened.get(s.task.id)?.draft).toBe("已编辑");
  expect(reopened.getReviewContext(s.task.id)).toEqual(s.context);
  await Promise.all([
    s.review.act("mode", s.task.id, "send"),
    s.review.act("mode", s.task.id, "send"),
  ]);
  expect(s.send).toHaveBeenCalledTimes(1);
  expect(s.store.get(s.task.id)?.delivery?.messageId).toBe("receipt");
});
it("persists ambiguous sends across restart and excludes them from retry", async () => {
  const s = await setup();
  s.send.mockRejectedValue(new Error("timeout"));
  await s.review.act("mode", s.task.id, "send");
  expect(s.store.get(s.task.id)?.status).toBe("unknown");
  const reopened = await LarkSubstituteTaskStore.open(s.home);
  expect(reopened.get(s.task.id)?.status).toBe("unknown");
  expect(await reopened.resetFailedForRetry([s.task.id], new Date().toISOString())).toEqual([]);
  await expect(s.review.act("mode", s.task.id, "send")).rejects.toThrow();
  expect(s.send).toHaveBeenCalledTimes(1);
});
it("rejects changed authority and wrong mode while allowing discard without sending", async () => {
  const s = await setup();
  s.validate.mockRejectedValue(new Error("changed"));
  await expect(s.review.act("foreign", s.task.id, "send")).rejects.toThrow();
  await expect(s.review.act("mode", s.task.id, "send")).rejects.toThrow("changed");
  expect(s.store.get(s.task.id)?.delivery).toBeUndefined();
  expect(s.store.get(s.task.id)?.status).toBe("failed");
  expect(await s.store.resetFailedForRetry([s.task.id], new Date().toISOString())).toEqual([
    s.task.id,
  ]);
  await s.review.stage(s.task.id, "新草稿", s.context);
  await s.review.act("mode", s.task.id, "discard");
  expect(s.store.get(s.task.id)?.status).toBe("discarded");
  expect(s.send).not.toHaveBeenCalled();
});
it("recovers interrupted sending as unknown and never deletes its receipt ledger", async () => {
  const s = await setup();
  await s.store.updateReply(s.task.id, ["review"], {
    status: "sending",
    delivery: { requestId: "request", body: "草稿", messageId: null },
  });
  expect(await s.store.deleteMany([s.task.id])).toEqual([]);
  const reopened = await LarkSubstituteTaskStore.open(s.home);
  expect(reopened.get(s.task.id)?.status).toBe("unknown");
  expect(await reopened.resetFailedForRetry([s.task.id], new Date().toISOString())).toEqual([]);
  expect(s.send).not.toHaveBeenCalled();
});
it("hides deleted drafts, keeps source dedupe and prevents a late answer from sending", async () => {
  const s = await setup();
  expect(await s.store.deleteMany([s.task.id])).toEqual([s.task.id]);
  expect(s.store.hasMessage("mode", "message")).toBe(true);
  expect(await s.review.stage(s.task.id, "迟到回答", s.context)).toBeNull();
  await expect(s.review.act("mode", s.task.id, "send")).rejects.toThrow();
  expect((await LarkSubstituteTaskStore.open(s.home)).list()).toEqual([]);
  expect(s.send).not.toHaveBeenCalled();
});
it("resumes paused generation while preserving unknown delivery protection", async () => {
  const s = await setup();
  await s.store.updateReply(s.task.id, ["review"], { status: "pending" });
  expect(await s.store.pause([s.task.id], new Date().toISOString())).toEqual([s.task.id]);
  expect(await s.store.resetFailedForRetry([s.task.id], new Date().toISOString())).toEqual([
    s.task.id,
  ]);
  expect(s.store.get(s.task.id)).toMatchObject({ status: "pending" });
  expect(s.store.get(s.task.id)?.draft).toBeUndefined();
});
