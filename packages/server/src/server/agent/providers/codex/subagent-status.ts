import { z } from "zod";
import type { CodexHistoryStatus } from "./thread-history.js";

interface CodexSubagentStatusClient {
  request(method: string, params?: unknown, timeoutMs?: number): Promise<unknown>;
}

const ThreadStatusSchema = z.object({
  thread: z.object({ status: z.unknown().optional() }),
});
const LatestTurnSchema = z.object({
  data: z.array(z.object({ status: z.unknown().optional() })),
});

/** A bounded runtime check; never reads or replaces the child's conversation. */
export async function readCodexSubagentStatus(
  client: CodexSubagentStatusClient,
  threadId: string,
): Promise<CodexHistoryStatus | null> {
  const { thread } = ThreadStatusSchema.parse(
    await client.request("thread/read", { threadId, includeTurns: false }, 5_000),
  );
  if (
    typeof thread.status === "object" &&
    thread.status !== null &&
    "type" in thread.status &&
    thread.status.type === "active"
  ) {
    return "running";
  }
  try {
    const { data } = LatestTurnSchema.parse(
      await client.request(
        "thread/turns/list",
        { threadId, limit: 1, sortDirection: "desc", itemsView: "notLoaded" },
        5_000,
      ),
    );
    switch (data[0]?.status) {
      case "completed":
        return "completed";
      case "failed":
        return "failed";
      case "interrupted":
        return "canceled";
      default:
        return null;
    }
  } catch {
    // Older Codex builds may not support the optional latest-turn query.
    return null;
  }
}
