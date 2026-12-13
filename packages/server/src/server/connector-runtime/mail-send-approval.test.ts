import { afterEach, expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { openDaemonDatabase } from "../database/index.js";
import { connectorRuntimeSchema } from "./schema.js";
import { MailSendService } from "./mail-send.js";

const cleanup: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanup.splice(0).toReversed()) close();
});

test("per-message approval gate declines before resolve and persists nothing", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "paseo-mail-approval-"));
  const db = openDaemonDatabase({
    path: path.join(dir, "db"),
    modules: [connectorRuntimeSchema],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let resolved = 0;
  const input = {
    ownerId: "owner",
    scopeId: "scope",
    connectorId: "mail",
    operationId: "declined",
    from: "a@example.com",
    to: ["b@example.com"],
    subject: "Test",
    text: "Body",
    approval: {
      approvalId: "decision-1",
      summary: "Send mail to b@example.com: Test",
      decidedBy: "user" as const,
      decidedAt: 1,
    },
  };
  const service = new MailSendService({
    db,
    authorize: () => true,
    resolve: async () => {
      resolved++;
      return {
        smtp: { host: "unused", auth: { user: "a", pass: "b" } },
        imap: { host: "unused", auth: { user: "a", pass: "b" } },
        sentMailbox: null,
      };
    },
    approve: () => false,
  });
  await expect(service.send(input)).rejects.toThrow(/approval declined/i);
  expect(resolved).toBe(0);
  expect(
    db.read((sql) => sql.get("SELECT id FROM connector_runtime_mail_sends WHERE id=?", "declined")),
  ).toBeUndefined();
});

test("approval gate accepts an approved decision and proceeds to resolve", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "paseo-mail-approval-ok-"));
  const db = openDaemonDatabase({
    path: path.join(dir, "db"),
    modules: [connectorRuntimeSchema],
    logger: pino({ level: "silent" }),
  });
  cleanup.push(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let resolved = 0;
  const input = {
    ownerId: "owner",
    scopeId: "scope",
    connectorId: "mail",
    operationId: "approved",
    from: "a@example.com",
    to: ["b@example.com"],
    subject: "Test",
    text: "Body",
    approval: {
      approvalId: "decision-2",
      summary: "Send mail to b@example.com: Test",
      decidedBy: "model" as const,
      decidedAt: 1,
    },
  };
  const service = new MailSendService({
    db,
    authorize: () => true,
    resolve: async () => {
      resolved++;
      throw new Error("resolve reached (no SMTP fixture in this test)");
    },
    approve: (value) => value.approval?.decidedBy === "model",
  });
  await expect(service.send(input)).rejects.toThrow(/resolve reached/);
  expect(resolved).toBe(1);
});
