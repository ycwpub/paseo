import type {
  QueuedInputProjection,
  QueuedInputStatus,
} from "@getpaseo/protocol/queued-input-messages";

/**
 * Pure, side-effect free view/decision helpers for the daemon-owned queued-input
 * queue. The daemon R3 store/service remain the sole source of truth; this only
 * classifies, sorts, normalizes, and classifies errors — it never re-implements
 * the store.
 */

export type DaemonQueueStatusKind = "mutable" | "uncertain" | "terminal";

/**
 * Mutable = still in the queue and editable/reorderable/deletable. Uncertain =
 * a delivery intent was written but native acceptance is unproven, so the item
 * stays visible and is only reconciled by the SAME id (never auto-resent).
 * Terminal = a final, immutable receipt (delivered/deleted/expired).
 */
export function classifyQueuedInputStatus(status: QueuedInputStatus): DaemonQueueStatusKind {
  switch (status) {
    case "queued":
      return "mutable";
    case "delivering":
    case "unknown":
      return "uncertain";
    case "delivered":
    case "deleted":
    case "expired":
      return "terminal";
  }
}

const statusKindPriority: Record<DaemonQueueStatusKind, number> = {
  mutable: 0,
  uncertain: 1,
  terminal: 2,
};

/**
 * Stable display sort: mutable first (authoritative store order), then
 * uncertain, then terminal receipts. Array.prototype.sort is stable, so records
 * within a group keep their store order.
 */
export function sortQueuedInputs(
  records: readonly QueuedInputProjection[],
): QueuedInputProjection[] {
  return [...records].sort((a, b) => {
    return (
      statusKindPriority[classifyQueuedInputStatus(a.status)] -
      statusKindPriority[classifyQueuedInputStatus(b.status)]
    );
  });
}

/** Normalize a queued prompt (string or content blocks) to displayable text. */
export function promptToText(prompt: string | unknown[]): string {
  if (typeof prompt === "string") return prompt;
  return prompt
    .map(contentPartToText)
    .filter((part) => part.length > 0)
    .join("\n");
}

function contentPartToText(part: unknown): string {
  if (typeof part === "string") return part;
  if (part && typeof part === "object") {
    const record = part as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    if (typeof record.content === "string") return record.content;
  }
  return "";
}

export type DaemonQueuedInputErrorKind = "stale-revision" | "conflict" | "unavailable" | "other";

/**
 * Best-effort error classification for the visible queue. The R3 server session
 * adapter surfaces store failures as a generic `handler_error`, but the store
 * itself throws `Error("revision")` on a CAS revision mismatch and
 * `Error("conflict")` on a same-id clash; classify those whenever the message
 * reaches the client so the UI can present a truthful stale-revision state
 * instead of a generic failure.
 */
export function classifyQueuedInputError(error: unknown): DaemonQueuedInputErrorKind {
  const message = error instanceof Error ? error.message : String(error);
  if (/revision/i.test(message)) return "stale-revision";
  if (/conflict/i.test(message)) return "conflict";
  if (/does not support|not support|daemonQueuedInput/i.test(message)) return "unavailable";
  return "other";
}

/** True when an edit/reorder/delete raced a concurrent revision change. */
export function isStaleRevisionError(error: unknown): boolean {
  const kind = classifyQueuedInputError(error);
  return kind === "stale-revision" || kind === "conflict";
}
