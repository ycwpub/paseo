import { createHash } from "node:crypto";
import type { AgentStreamEvent } from "./agent-sdk-types.js";

export const RUN_PROGRESS_ENTRY_LIMIT = 512;
type TimelineEvent = Extract<AgentStreamEvent, { type: "timeline" }>;
type TaskItem = Extract<TimelineEvent["item"], { type: "todo" }>["items"][number];
const digest = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export interface NativeLifecycleProgress {
  turnId: string;
  atMs: number;
  lifecycle?: object;
}

function summarizeTasks(
  items: TaskItem[],
): { key: string; score: number; completed: number } | null {
  let score = 0;
  let completed = 0;
  const identity = createHash("sha256");
  for (const item of items) {
    if (!item.text.trim()) continue;
    let rank = -1;
    if (item.status === "completed" && item.completed) rank = 2;
    if (item.status === "in_progress" && !item.completed) rank = 1;
    if (item.status === "pending" && !item.completed) rank = 0;
    if (rank < 0) return null;
    identity.update(JSON.stringify([item.id, item.text]));
    score += rank;
    if (rank === 2) completed++;
  }
  return { key: identity.digest("hex"), score, completed };
}

/** A provider-derived ordinal, not a fabricated native wire sequence. */
export class NativeProgressClock {
  private ordinal = 0;
  private nativeTurnId?: string;
  private startedAt = -1;
  private completedAt = -1;
  private startedLifecycles = new WeakSet<object>();
  private completedLifecycles = new WeakSet<object>();
  private readonly compactions = new Map<string, number>();
  private compactionTurnId?: string;
  private compactionStartedAt = -1;
  private compactionCompletedAt = -1;

  tag(event: TimelineEvent, advances: boolean, native?: NativeLifecycleProgress): TimelineEvent {
    if (native) {
      if (!Number.isSafeInteger(native.atMs) || native.atMs < 0)
        return { ...event, livenessProgressOrdinal: this.ordinal };
      if (this.nativeTurnId !== native.turnId) {
        this.nativeTurnId = native.turnId;
        this.startedAt = -1;
        this.completedAt = -1;
        this.startedLifecycles = new WeakSet();
        this.completedLifecycles = new WeakSet();
      }
      const started = event.item.type === "tool_call" && event.item.status === "running";
      const previous = started ? this.startedAt : this.completedAt;
      const seen = started ? this.startedLifecycles : this.completedLifecycles;
      // Equal milliseconds are not an identity. Canonical commands supply their
      // accepted ledger lifecycle, weakly held so evicted commands leave no log.
      const distinctLifecycle =
        native.lifecycle !== undefined &&
        !seen.has(native.lifecycle) &&
        (started || this.startedLifecycles.has(native.lifecycle));
      advances =
        advances && (native.atMs > previous || (native.atMs === previous && distinctLifecycle));
      if (advances) {
        if (native.lifecycle) seen.add(native.lifecycle);
        if (started) this.startedAt = native.atMs;
        else this.completedAt = native.atMs;
      }
    }
    if (advances && this.ordinal < Number.MAX_SAFE_INTEGER) this.ordinal++;
    return { ...event, livenessProgressOrdinal: this.ordinal };
  }

  tagCompaction(
    event: TimelineEvent,
    turnId: string,
    itemId?: string,
    atMs?: number,
  ): TimelineEvent {
    if (event.item.type !== "compaction") return this.tag(event, false);
    if (this.compactionTurnId !== turnId) {
      this.compactionTurnId = turnId;
      this.compactions.clear();
      this.compactionStartedAt = -1;
      this.compactionCompletedAt = -1;
    }
    const key = digest([turnId, itemId]);
    const rank = event.item.status === "loading" ? 1 : 2;
    const previous = this.compactions.get(key) ?? 0;
    const retained = this.compactions.has(key) || this.compactions.size < RUN_PROGRESS_ENTRY_LIMIT;
    const previousAt = rank === 1 ? this.compactionStartedAt : this.compactionCompletedAt;
    if (atMs !== undefined && (!Number.isSafeInteger(atMs) || atMs < 0))
      return this.tag(event, false);
    const advances =
      rank > previous &&
      (atMs === undefined ? retained : atMs > previousAt || (atMs === previousAt && retained));
    if (advances && retained) this.compactions.set(key, rank);
    if (advances && atMs !== undefined) {
      if (rank === 1) this.compactionStartedAt = atMs;
      else this.compactionCompletedAt = atMs;
    }
    return this.tag(event, advances);
  }
}

/** Bounded evidence retained for the logical run; nothing is evicted and replayed as fresh. */
export class RunProgress {
  private nativeOrdinal = 0;
  private readonly fingerprints = new Set<string>();
  private readonly tasks = new Map<string, number>();
  private readonly taskSnapshots = new Map<string, { score: number; completed: number }>();
  private compaction = 0;

  observe(event: AgentStreamEvent): boolean {
    if (event.type !== "timeline") return false;
    const item = event.item;
    if (item.type === "todo") return this.observeTasks(item.items);
    if (item.type === "compaction") {
      if (event.livenessProgressOrdinal !== undefined)
        return this.observeOrdinal(event.livenessProgressOrdinal);
      let rank = 0;
      if (item.status === "loading") rank = 1;
      if (item.status === "completed") rank = 2;
      if (rank <= this.compaction) return false;
      this.compaction = rank;
      return true;
    }
    if (
      !((item.type === "assistant_message" || item.type === "reasoning") && item.text.trim()) &&
      item.type !== "tool_call"
    )
      return false;
    if (event.livenessProgressOrdinal !== undefined) {
      return this.observeOrdinal(event.livenessProgressOrdinal);
    }
    const fingerprint = digest(
      item.type === "tool_call"
        ? [item.type, item.callId, item.name, item.status, item.detail]
        : [item.type, item.text],
    );
    if (this.fingerprints.has(fingerprint) || this.fingerprints.size >= RUN_PROGRESS_ENTRY_LIMIT)
      return false;
    this.fingerprints.add(fingerprint);
    return true;
  }

  private observeOrdinal(ordinal: number): boolean {
    if (!Number.isSafeInteger(ordinal) || ordinal <= this.nativeOrdinal) return false;
    this.nativeOrdinal = ordinal;
    return true;
  }

  private observeTasks(items: TaskItem[]): boolean {
    const summary = summarizeTasks(items);
    if (!summary) return false;
    let advanced = false;
    // Full native plans have no maxItems. Retain a digest and monotone substantive
    // totals per plan, rather than a membership log proportional to its steps.
    const { key: snapshotKey, score, completed } = summary;
    const snapshot = this.taskSnapshots.get(snapshotKey);
    if (
      score > (snapshot?.score ?? 0) &&
      completed >= (snapshot?.completed ?? 0) &&
      (snapshot !== undefined || this.taskSnapshots.size < RUN_PROGRESS_ENTRY_LIMIT)
    ) {
      this.taskSnapshots.set(snapshotKey, { score, completed });
      advanced = true;
    }
    for (const item of items) {
      if (!item.text.trim() || item.status === "pending") continue;
      const rank = item.completed ? 2 : 1;
      const key = digest([item.id, item.text]);
      const previous = this.tasks.get(key);
      if (previous === undefined && this.tasks.size >= RUN_PROGRESS_ENTRY_LIMIT) continue;
      if (previous !== undefined && rank <= previous) continue;
      this.tasks.set(key, rank);
      if (rank > 0) advanced = true;
    }
    return advanced;
  }
}
