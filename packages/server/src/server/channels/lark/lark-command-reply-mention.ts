import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";
import { DEFAULT_LARK_COMMAND_REPLY_SIGNATURE } from "@getpaseo/protocol/channel/lark/command-types";
import { commandIdentity } from "./lark-command-config.js";
import {
  extractLarkReplyMentionDirective,
  larkReplySenderId,
  shouldMentionLarkReplySender,
} from "./lark-reply-mention.js";

type ReplySource = Pick<
  LarkCommandExecution,
  "configurationSnapshot" | "identity" | "senderOpenId" | "senderName"
>;

export function larkCommandReplyText(config: { replySignature?: string }, answer: string): string {
  const signature = (config.replySignature ?? DEFAULT_LARK_COMMAND_REPLY_SIGNATURE).trim();
  let text = answer.trimStart();
  const labels = [signature, DEFAULT_LARK_COMMAND_REPLY_SIGNATURE].filter(Boolean);
  let leading = labels.find((label) => text.startsWith(label));
  while (leading) {
    text = text.slice(leading.length).trimStart();
    leading = labels.find((label) => text.startsWith(label));
  }
  return signature ? `${signature}\n\n${text}` : text;
}

export function larkCommandReplySenderId(
  execution: ReplySource,
  sourceText: string,
): string | null {
  if (!shouldMentionLarkReplySender(execution.configurationSnapshot, sourceText)) return null;
  if (execution.identity) return larkReplySenderId(execution.identity, execution.senderOpenId);
  return commandIdentity(execution.configurationSnapshot).type === "bot"
    ? execution.senderOpenId
    : null;
}

export function personalCommandReplyInput(
  execution: ReplySource,
  sourceText: string,
  answer: string,
) {
  const directive = extractLarkReplyMentionDirective(answer);
  const text = larkCommandReplyText(execution.configurationSnapshot, directive.text);
  const senderId = directive.mentionUser ? larkCommandReplySenderId(execution, sourceText) : null;
  if (!senderId) return { text };
  const name = execution.senderName?.trim().replace(/^@/u, "") || senderId;
  return {
    text: `@${name} ${text}`,
    mentions: [{ userId: senderId, content: name, offset: 0 }],
  };
}
