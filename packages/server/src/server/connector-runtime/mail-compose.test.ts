import { expect, test } from "vitest";
import { MailSendRequestSchema } from "@getpaseo/protocol/connector-runtime";
import { summarizeMailSend, approveMailSend, buildMailReply } from "./mail-compose.js";

const draft = {
  from: "a@example.com",
  to: ["b@example.com"],
  subject: "Review",
  text: "body",
};

test("summarizes a send for the owner-decision card", () => {
  expect(summarizeMailSend(draft)).toBe("Send mail to b@example.com: Review");
  expect(summarizeMailSend({ ...draft, to: ["b@example.com", "c@example.com"] })).toBe(
    "Send mail to b@example.com; c@example.com: Review",
  );
});

test("approval reference validates and preserves the model/user decision", () => {
  const approval = approveMailSend(draft, {
    approvalId: "decision-1",
    decidedBy: "model",
    decidedAt: 1700000000000,
  });
  expect(approval).toMatchObject({
    approvalId: "decision-1",
    decidedBy: "model",
    summary: "Send mail to b@example.com: Review",
  });
  const request = MailSendRequestSchema.parse({
    ownerId: "owner",
    scopeId: "scope",
    connectorId: "mail",
    operationId: "op-1",
    ...draft,
    approval,
  });
  expect(request.approval?.decidedBy).toBe("model");
  expect(() =>
    MailSendRequestSchema.parse({
      ownerId: "owner",
      scopeId: "scope",
      connectorId: "mail",
      operationId: "op-1",
      ...draft,
      approval: { approvalId: "x", decidedBy: "user" as const, decidedAt: 0 },
    }),
  ).toThrow(/summary/i);
});

test("builds a reply draft with inReplyTo and quoted original body", () => {
  const reply = buildMailReply(
    "a@example.com",
    { sender: "b@example.com", messageId: "<m@example.com>", subject: "Hello", body: "original" },
    "my reply",
  );
  expect(reply).toMatchObject({
    from: "a@example.com",
    to: ["b@example.com"],
    subject: "Re: Hello",
    inReplyTo: "<m@example.com>",
  });
  expect(reply.text).toContain("my reply");
  expect(reply.text).toContain("> original");
  expect(() => buildMailReply("a@example.com", { subject: "x" }, "body")).toThrow();
});
