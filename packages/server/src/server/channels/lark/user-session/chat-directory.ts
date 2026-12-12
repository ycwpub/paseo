import { randomUUID } from "node:crypto";
import type {
  LarkUserChatRange,
  LarkUserChatProgress,
  LarkUserIdentityResponse,
} from "@getpaseo/protocol/channel/lark/user-identity";
import type { LarkChatDirectoryOptions } from "./protocol/client.js";
import { LarkUserError } from "./errors.js";

type DirectoryResult = Pick<LarkUserIdentityResponse, "chats" | "chatQuery">;
interface DirectoryQuery {
  id: string;
  accountId: string;
  range: LarkUserChatRange;
  controller: AbortController;
  progress: LarkUserChatProgress;
  value?: DirectoryResult;
  error?: unknown;
  lease: NodeJS.Timeout;
  deadline: NodeJS.Timeout;
}

export class LarkChatDirectory {
  private readonly queries = new Map<string, DirectoryQuery>();

  start(
    accountId: string,
    range: LarkUserChatRange,
    load: (options: LarkChatDirectoryOptions) => Promise<DirectoryResult>,
  ): DirectoryResult {
    this.cancel(accountId);
    const controller = new AbortController();
    const query: DirectoryQuery = {
      id: randomUUID(),
      accountId,
      range,
      controller,
      progress: { stage: "feed", pages: 0, discovered: 0, processed: 0, total: 0 },
      lease: setTimeout(() => this.cancel(accountId), 60_000),
      deadline: setTimeout(() => {
        query.error = new LarkUserError("会话读取超过 15 分钟，请缩小时间范围后重试。");
        controller.abort(query.error);
      }, 900_000),
    };
    query.lease.unref();
    query.deadline.unref();
    this.queries.set(accountId, query);
    void load({
      signal: controller.signal,
      onProgress: (progress) => {
        if (!controller.signal.aborted) query.progress = progress;
      },
    }).then(
      (value) => {
        if (!controller.signal.aborted) query.value = value;
        clearTimeout(query.deadline);
        return undefined;
      },
      (error: unknown) => {
        if (!controller.signal.aborted) query.error = error;
        controller.abort(error);
        clearTimeout(query.deadline);
      },
    );
    return this.snapshot(query);
  }

  read(accountId: string, id: string, range: LarkUserChatRange, cancel = false): DirectoryResult {
    const query = this.queries.get(accountId);
    if (!query || query.id !== id) throw new LarkUserError("会话读取已结束或取消，请重新读取。");
    if (
      range.startTime !== query.range.startTime ||
      range.endTime !== query.range.endTime ||
      !!range.groupsOnly !== !!query.range.groupsOnly
    )
      throw new LarkUserError("会话读取的时间范围已变化，请重新读取。");
    if (cancel) {
      query.progress = { ...query.progress, stage: "cancelled" };
      this.cancel(accountId);
      return this.snapshot(query);
    }
    query.lease.refresh();
    if (query.error !== undefined) {
      this.cancel(accountId);
      throw query.error;
    }
    const snapshot = this.snapshot(query);
    if (query.value) this.cancel(accountId);
    return snapshot;
  }

  cancel(accountId: string) {
    const query = this.queries.get(accountId);
    if (!query) return;
    this.queries.delete(accountId);
    clearTimeout(query.lease);
    clearTimeout(query.deadline);
    query.controller.abort(new LarkUserError("会话读取已取消。"));
  }

  stop() {
    for (const accountId of this.queries.keys()) this.cancel(accountId);
  }

  private snapshot(query: DirectoryQuery): DirectoryResult {
    if (query.value)
      return {
        ...query.value,
        chatQuery: { ...query.value.chatQuery!, queryId: query.id, progress: query.progress },
      };
    return {
      chatQuery: {
        ...query.range,
        queryId: query.id,
        complete: false,
        missingTimeCount: 0,
        progress: query.progress,
      },
    };
  }
}
