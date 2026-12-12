import type { LarkReplyMode } from "@getpaseo/protocol/channel/lark/reply-mode";

/** A quoted main-chat message may have a root, but only a separate thread identifies a topic. */
export function effectiveLarkReplyMode(
  preferred: LarkReplyMode | undefined,
  source: { messageId: string; threadId?: string | null; rootMessageId?: string | null },
): LarkReplyMode {
  return source.threadId && source.threadId !== source.messageId
    ? "thread"
    : (preferred ?? "thread");
}
