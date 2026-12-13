import { z } from "zod";
import {
  MailComposeDraftSchema,
  MailSendApprovalSchema,
  type MailComposeDraft,
  type MailSendApproval,
} from "@getpaseo/protocol/connector-runtime";

export interface MailReplyOriginal {
  sender?: string;
  recipient?: string;
  messageId?: string;
  subject?: string;
  body?: string;
}

/** Mirrors the original per-message approval summary shown on the owner-decision card. */
export function summarizeMailSend(draft: MailComposeDraft): string {
  const parsed = MailComposeDraftSchema.parse(draft);
  return `Send mail to ${parsed.to.join("; ")}: ${parsed.subject}`;
}

export function approveMailSend(
  draft: MailComposeDraft,
  options: { approvalId: string; decidedBy: "user" | "model"; decidedAt: number },
): MailSendApproval {
  return MailSendApprovalSchema.parse({
    approvalId: options.approvalId,
    summary: summarizeMailSend(draft),
    decidedBy: options.decidedBy,
    decidedAt: options.decidedAt,
  });
}

function quotedBody(text: string | undefined): string {
  if (!text) return "";
  return `\n\n> ${text.replace(/\r?\n/g, "\n> ")}`;
}

/** Builds a reply draft from a durable inbox message; caller owns the From account identity. */
export function buildMailReply(
  account: string,
  original: MailReplyOriginal,
  text: string,
): MailComposeDraft {
  const from = z.email().parse(account);
  const sender = z.email().parse(original.sender ?? "");
  const subject = /^(?:\s*re:\s*)+/i.test(original.subject ?? "")
    ? (original.subject ?? "")
    : `Re: ${original.subject ?? ""}`;
  return MailComposeDraftSchema.parse({
    from,
    to: [sender],
    subject: subject.slice(0, 1000),
    text: `${text}${quotedBody(original.body)}`.slice(0, 80000),
    ...(original.messageId ? { inReplyTo: original.messageId } : {}),
  });
}
