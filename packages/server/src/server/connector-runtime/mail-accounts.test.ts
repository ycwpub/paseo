import { expect, test } from "vitest";
import { z } from "zod";
import {
  parseMailAccountBindings,
  mailConnectorPorts,
  resolveMailSendConnection,
} from "./mail-accounts.js";
import type { ConfiguredSource } from "@getpaseo/protocol/connector-runtime";

const imap = {
  host: "imap.example.com",
  port: 993,
  secure: true as const,
  auth: { user: "a@example.com", pass: "secret" },
};
const smtp = {
  host: "smtp.example.com",
  port: 465,
  secure: true as const,
  auth: { user: "a@example.com", pass: "secret" },
};

test("parses a legacy single-account daemon config", () => {
  const bindings = parseMailAccountBindings(imap);
  expect(bindings.size).toBe(1);
  const binding = bindings.get("a@example.com");
  expect(binding).toMatchObject({ account: "a@example.com", sentMailbox: null });
  expect(binding?.smtp).toBeUndefined();
});

test("parses multiple explicit accounts with per-account SMTP and sent mailbox", () => {
  const bindings = parseMailAccountBindings([
    { account: "a@example.com", imap, smtp, sentMailbox: "Sent" },
    {
      account: "b@example.com",
      imap: { ...imap, auth: { user: "b@example.com", pass: "secret" } },
    },
  ]);
  expect(bindings.size).toBe(2);
  expect(bindings.get("a@example.com")?.sentMailbox).toBe("Sent");
  expect(resolveMailSendConnection(bindings, "a@example.com")?.smtp.host).toBe("smtp.example.com");
  expect(resolveMailSendConnection(bindings, "b@example.com")).toBeUndefined();
});

test("rejects duplicate accounts, oversized lists and SMTP/IMAP account mismatch", () => {
  expect(() =>
    parseMailAccountBindings([
      { imap, smtp: { ...smtp, auth: { user: "other@example.com", pass: "x" } } },
    ]),
  ).toThrow(/must match/);
  expect(() => parseMailAccountBindings([])).toThrow(/1-8/);
  expect(() => parseMailAccountBindings([{ imap }, { imap: { ...imap } }])).toThrow(
    /Duplicate mail account/,
  );
});

test("mail connector ports fence authorization and resolve per-account imap", async () => {
  const bindings = parseMailAccountBindings([{ account: "a@example.com", imap, smtp }]);
  const source: ConfiguredSource = {
    ownerId: "owner",
    scopeId: "scope",
    connectorId: "mail",
    kind: "mail",
    account: "a@example.com",
    credentialRef: "daemon:persona-mail",
    settings: { mailboxes: ["INBOX"] },
    enabled: true,
  };
  const allowed = { value: true };
  const ports = mailConnectorPorts(bindings, { authorize: () => allowed.value });
  await expect(ports.resolveMail!(source)).resolves.toMatchObject({ host: "imap.example.com" });
  await expect(ports.resolveMail!({ ...source, account: "unknown@example.com" })).rejects.toThrow(
    /unavailable|denied/,
  );
  allowed.value = false;
  await expect(ports.resolveMail!(source)).rejects.toThrow(/revoked/);
  expect(z.string().email().safeParse("a@example.com").success).toBe(true);
});
