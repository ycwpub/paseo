import type { LarkIncomingMessage } from "./proto.js";

export interface PrivateScanHistory {
  messages: LarkIncomingMessage[];
  latestOwnerReplyTime: () => Promise<number | null>;
}
interface PrivateScanHistoryInput {
  lastPosition: number;
  startMs: number;
  endMs: number;
  nowMs: number;
  ownerId: string;
  signal?: AbortSignal;
  read: (start: number, end: number) => Promise<LarkIncomingMessage[]>;
}
function time(message: LarkIncomingMessage): number {
  const value = message.createTime;
  if (!Number.isFinite(value) || value <= 0) return 0;
  return value < 1_000_000_000_000 ? value * 1000 : value;
}

/** Position pages are chronological. Cache metadata for this one scan only. */
export async function readPrivateScanHistory(
  input: PrivateScanHistoryInput,
): Promise<PrivateScanHistory> {
  input.signal?.throwIfAborted();
  const lastPage = Math.ceil(input.lastPosition / 100) - 1;
  const pages = new Map<number, LarkIncomingMessage[]>();
  const read = async (page: number) => {
    input.signal?.throwIfAborted();
    const hit = pages.get(page);
    if (hit) return hit;
    const result = await input.read(page * 100 + 1, Math.min(input.lastPosition, (page + 1) * 100));
    input.signal?.throwIfAborted();
    const ordered = result.sort((a, b) => a.position - b.position);
    pages.set(page, ordered);
    return ordered;
  };
  let low = 0,
    high = lastPage,
    boundary = -1,
    fallback = false;
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const messages = await read(mid);
    if (!messages.length || messages.some((m) => !time(m))) {
      // Deleted positions or unknown timestamps cannot establish a time boundary.
      fallback = true;
      break;
    }
    if (messages.some((m) => time(m) <= input.endMs)) {
      boundary = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  const found = new Map<string, LarkIncomingMessage>();
  for (let page = fallback ? lastPage : boundary; page >= 0; page--) {
    const messages = await read(page);
    for (const message of messages) {
      if (
        message.raw.status !== 2 &&
        time(message) >= input.startMs &&
        time(message) <= input.endMs
      )
        found.set(message.messageId, message);
    }
    if (
      messages.length &&
      messages.every((m) => time(m) > 0) &&
      messages.some((m) => time(m) < input.startMs)
    )
      break;
  }
  let reply: Promise<number | null> | undefined;
  return {
    messages: [...found.values()].sort((a, b) => a.position - b.position),
    latestOwnerReplyTime: () =>
      (reply ??= (async () => {
        for (let page = lastPage; page >= 0; page--) {
          const messages = await read(page);
          const replies = messages.filter(
            (m) =>
              m.fromId === input.ownerId &&
              m.raw.status !== 2 &&
              time(m) >= input.startMs &&
              time(m) <= input.nowMs,
          );
          if (replies.length) return Math.max(...replies.map(time));
          if (
            messages.length &&
            messages.every((m) => time(m) > 0) &&
            messages.some((m) => time(m) < input.startMs)
          )
            break;
        }
        return null;
      })()),
  };
}
