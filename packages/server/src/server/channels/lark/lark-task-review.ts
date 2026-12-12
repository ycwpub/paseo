import { createHash } from "node:crypto";
import type { LarkSubstituteTask } from "@getpaseo/protocol/messages";
import type { LarkSubstituteTaskStore } from "./lark-substitute-task-store.js";
import type { LarkTaskReviewContext } from "./lark-task-review-context.js";

export const larkTaskFingerprint = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("hex");
interface Receipt {
  messageId: string | null;
  threadId?: string | null;
}
export class LarkTaskReview {
  private readonly queues = new Map<string, Promise<unknown>>();
  constructor(
    private readonly options: {
      store: LarkSubstituteTaskStore;
      validate: (task: LarkSubstituteTask, context: LarkTaskReviewContext) => Promise<void>;
      send: (task: LarkSubstituteTask, context: LarkTaskReviewContext) => Promise<Receipt | null>;
      finish?: (
        task: LarkSubstituteTask,
        context: LarkTaskReviewContext,
        receipt: Receipt,
      ) => Promise<void>;
    },
  ) {}
  private queue<T>(id: string, work: () => Promise<T>) {
    const next = (this.queues.get(id) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.queues.set(id, next);
    void next
      .catch(() => undefined)
      .finally(() => {
        if (this.queues.get(id) === next) this.queues.delete(id);
      });
    return next;
  }
  stage(id: string, draft: string, context: LarkTaskReviewContext) {
    return this.options.store.stageReview(id, draft, context);
  }
  async complete(
    id: string,
    draft: string,
    context: LarkTaskReviewContext,
    sendMode: "auto" | "review",
    send: () => Promise<Receipt | null>,
  ): Promise<{ held: boolean; sent: Receipt | null }> {
    const task = await this.stage(id, draft, context);
    if (!task) return { held: true, sent: null };
    if (sendMode === "review") return { held: true, sent: null };
    let sent: Receipt | null = null;
    await this.act(task.modeId, id, "send", undefined, async () => {
      sent = await send();
      return sent;
    });
    // Automatic bot replies retain their existing terminal status; the receipt identifies delivery.
    if (this.options.store.get(id)?.status === "sent")
      await this.options.store.updateReply(id, ["sent"], { status: "completed" });
    return { held: false, sent };
  }
  act(
    modeId: string,
    id: string,
    decision: "save" | "send" | "discard",
    body?: string,
    send?: () => Promise<Receipt | null>,
  ) {
    // oxlint-disable-next-line complexity -- Serialize decisions with both preflight and durable-send checks.
    return this.queue(id, async () => {
      const { store } = this.options;
      let task = store.get(id);
      if (!task || task.modeId !== modeId) throw new Error("任务不属于当前替身。");
      if (task.status === "sent" || task.status === "discarded") return task.status === "sent";
      if (task.status !== "review" || task.delivery)
        throw new Error("当前任务不可审核，发送结果待核对的任务不会重发。");
      if (decision === "discard") {
        await store.updateReply(id, ["review"], { status: "discarded" });
        return false;
      }
      if (body !== undefined) {
        await store.updateReply(id, ["review"], { draft: body });
        task = store.get(id)!;
      }
      if (decision === "save") return false;
      if (!task.draft?.trim()) throw new Error("回答正文不能为空。");
      const context = store.getReviewContext(id);
      if (!context) throw new Error("缺少发送上下文，请重新生成草稿。");
      try {
        await this.options.validate(task, context);
      } catch (error) {
        await store.updateReply(id, ["review"], {
          status: "failed",
          failureStage: "processing",
          error: error instanceof Error ? error.message : "发送权限已变化，请重新生成草稿。",
        });
        throw error;
      }
      const delivery = {
        requestId: larkTaskFingerprint([id, task.messageId]),
        body: task.draft,
        messageId: null,
      };
      await store.updateReply(id, ["review"], { status: "sending", delivery, error: null });
      // From this write onward, failures can no longer be retried as generation failures.
      let receipt: Receipt | null;
      try {
        await this.options.validate(task, context);
        receipt = await (send ? send() : this.options.send(task, context));
        if (!receipt?.messageId) throw new Error("缺少发送回执");
      } catch {
        await store.updateReply(id, ["sending"], {
          status: "unknown",
          error: "发送结果不确定，请在飞书核对；不会自动重发。",
        });
        return false;
      }
      await store.updateReply(id, ["sending"], {
        status: "sent",
        delivery: { ...delivery, messageId: receipt.messageId },
        completedAt: new Date().toISOString(),
      });
      try {
        if (!send) await this.options.finish?.(store.get(id)!, context, receipt);
      } catch {
        /* Keep successful delivery even when cleanup fails. */
      }
      return true;
    });
  }
}
