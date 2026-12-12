import type { LarkTaskIdentitySnapshot } from "@getpaseo/protocol/channel/lark/task-identity";
import { extractLarkUserMentionDirective } from "./lark-message-format.js";

export function extractLarkReplyMentionDirective(text: string) {
  const result = extractLarkUserMentionDirective(text);
  // No model directive uses the configured default; an explicit none still opts out.
  return { text: result.text, mentionUser: result.mentionUser || result.text === text };
}

const NO_REPLY_MENTION_PATTERNS = [
  /(?:不要|不用|别|无需|不必)\s*(?:再)?\s*(?:@|at|艾特|提及|tag|mention)/i,
  /\b(?:no|dont|don't|do not|without)\s+(?:@|at|mention|tag)s?\b/i,
];

export function shouldMentionLarkReplySender(
  config: { replyMentionSender?: boolean },
  sourceText: string,
): boolean {
  return (
    config.replyMentionSender !== false &&
    !NO_REPLY_MENTION_PATTERNS.some((pattern) => pattern.test(sourceText))
  );
}

// Chat mappings do not map participants. Never guess a cross-authority user ID.
export function larkReplySenderId(
  identity: Pick<LarkTaskIdentitySnapshot, "read" | "reply">,
  senderId: string | null,
): string | null {
  if (!senderId) return null;
  if (identity.read.type === "user" && identity.reply.type === "user")
    return /^\d+$/u.test(senderId) ? senderId : null;
  if (
    identity.read.type === "bot" &&
    identity.reply.type === "bot" &&
    identity.read.botId === identity.reply.botId
  )
    return senderId;
  return null;
}
