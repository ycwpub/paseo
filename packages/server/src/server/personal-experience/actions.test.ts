import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { personalExperienceSchema } from "./schema.js";
import { PersonalExperienceService } from "./service.js";
import { ExperienceActionService } from "./actions.js";

let root: string;
let db: DaemonDatabase;
let service: PersonalExperienceService;
const owner = {
  ownerId: "alice",
  scopes: ["experience:read", "experience:write", "experience:send"],
};
const open = () =>
  openDaemonDatabase({
    path: join(root, "db.sqlite"),
    modules: [personalExperienceSchema],
    logger: pino({ level: "silent" }),
  });
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "experience-actions-"));
  db = open();
  service = new PersonalExperienceService(db, { mode: "live" });
});
afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});
function submit() {
  const card = service.createCard(owner, {
    conversationId: "chat",
    title: "Meal",
    kind: "form",
    fields: [{ id: "meal", label: "Meal", kind: "text" }],
    values: {},
  });
  const input = {
    cardId: card.id,
    expectedRevision: 1,
    clientSubmitId: "one",
    values: { meal: "Soup" },
  };
  return { card, input, receipt: service.submitCard(owner, input) };
}
test("persistent cards accept new revisions and retain old retry receipts after update/reopen", () => {
  const { card, input, receipt } = submit();
  const updated = service.updateCard(owner, {
    cardId: card.id,
    expectedRevision: 2,
    title: "Again",
  });
  const second = service.submitCard(owner, {
    ...input,
    expectedRevision: updated.revision,
    clientSubmitId: "two",
    values: { meal: "Rice" },
  });
  db.close();
  db = open();
  service = new PersonalExperienceService(db, { mode: "live" });
  expect(service.submitCard(owner, input)).toEqual(receipt);
  expect(service.listSubmissions(owner, card.id)).toEqual([receipt, second]);
  expect(() => service.submitCard(owner, { ...input, expectedRevision: 4 })).toThrow(
    /IDEMPOTENCY_CONFLICT/,
  );
  expect(() => service.submitCard(owner, { ...input, clientSubmitId: "stale" })).toThrow(
    /REVISION_CONFLICT/,
  );
  expect(() => service.listSubmissions({ ...owner, ownerId: "bob" }, card.id)).toThrow(/NOT_FOUND/);
});
test("trusted registration, retry, cancellation and unknown no-resend survive SQLite reopen", async () => {
  const { card, receipt } = submit();
  let version = "source-1";
  let calls = 0;
  let outcome: "sent" | "not_sent" | "unknown" = "not_sent";
  const ports = {
    source: () => ({
      cardId: card.id,
      conversationId: "chat",
      version,
      trusted: true,
      expiresAt: Date.now() + 60000,
    }),
    authorize: async () => true,
    deliver: async () => {
      calls++;
      return { outcome };
    },
  };
  let actions = new ExperienceActionService(db, ports);
  const input = { submissionId: receipt.id, clientActionId: "action" };
  const action = actions.register(owner, input);
  expect(actions.register(owner, input)).toEqual(action);
  expect(() => actions.register({ ...owner, ownerId: "bob" }, input)).toThrow(/NOT_FOUND/);
  expect((await actions.deliver(owner, action.id)).state).toBe("retryable");
  outcome = "unknown";
  expect((await actions.deliver(owner, action.id)).state).toBe("unknown");
  db.close();
  db = open();
  actions = new ExperienceActionService(db, ports);
  expect((await actions.deliver(owner, action.id)).state).toBe("unknown");
  expect(calls).toBe(2);
  expect(() => actions.cancel(owner, action.id)).toThrow(/ACTION_UNCERTAIN/);
  const cancel = actions.register(owner, { ...input, clientActionId: "cancel" });
  expect(actions.cancel(owner, cancel.id).state).toBe("cancelled");
  await actions.deliver(owner, cancel.id);
  expect(calls).toBe(2);
  const stale = actions.register(owner, { ...input, clientActionId: "stale" });
  version = "changed";
  await expect(actions.deliver(owner, stale.id)).rejects.toThrow(/SOURCE_CHANGED/);
  expect(calls).toBe(2);
});
test("in-flight duplicate, revocation during authorization, thrown transport and recovery never resend", async () => {
  const { card, receipt } = submit();
  let trusted = true;
  let release!: () => void;
  let calls = 0;
  const actions = new ExperienceActionService(db, {
    source: () => ({
      cardId: card.id,
      conversationId: "chat",
      version: "v1",
      trusted,
      expiresAt: Date.now() + 60000,
    }),
    authorize: async () => true,
    deliver: async () => {
      calls++;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      throw new Error("reply lost");
    },
  });
  const action = actions.register(owner, { submissionId: receipt.id, clientActionId: "a" });
  const pending = actions.deliver(owner, action.id);
  await new Promise((resolve) => setImmediate(resolve));
  expect((await actions.deliver(owner, action.id)).state).toBe("in_flight");
  expect(() => actions.cancel(owner, action.id)).toThrow(/ACTION_UNCERTAIN/);
  release();
  expect((await pending).state).toBe("unknown");
  await actions.deliver(owner, action.id);
  expect(calls).toBe(1);
  const revoked = actions.register(owner, { submissionId: receipt.id, clientActionId: "revoked" });
  trusted = false;
  await expect(actions.deliver(owner, revoked.id)).rejects.toThrow(/UNTRUSTED_SOURCE/);
  expect(calls).toBe(1);
  db.write((sql) =>
    sql.run(
      "UPDATE experience_actions SET payload = json_set(payload, '$.state', 'in_flight') WHERE id = ?",
      revoked.id,
    ),
  );
  expect(actions.recoverInterrupted(owner)).toBe(1);
  expect(actions.get(owner, revoked.id).state).toBe("unknown");
});
test("authorization races recheck expiry/trust/cancel before the durable in-flight commit", async () => {
  const { card, receipt } = submit();
  let now = 1000;
  let trusted = true;
  let approve = true;
  let calls = 0;
  let release!: () => void;
  const actions = new ExperienceActionService(
    db,
    {
      source: () => ({
        cardId: card.id,
        conversationId: "chat",
        version: "v1",
        trusted,
        expiresAt: 2000,
      }),
      authorize: async () => {
        await new Promise<void>((resolve) => {
          release = resolve;
        });
        return approve;
      },
      deliver: async () => {
        calls++;
        return { outcome: "sent" };
      },
    },
    () => now,
  );
  const register = (id: string) =>
    actions.register(owner, { submissionId: receipt.id, clientActionId: id });
  const revoked = register("revoked-race");
  const first = actions.deliver(owner, revoked.id);
  trusted = false;
  release();
  await expect(first).rejects.toThrow(/UNTRUSTED_SOURCE/);
  expect(actions.get(owner, revoked.id).attempts).toBe(0);
  trusted = true;
  const expired = register("expired-race");
  const second = actions.deliver(owner, expired.id);
  now = 2000;
  release();
  await expect(second).rejects.toThrow(/EXPIRED/);
  expect(actions.get(owner, expired.id).state).toBe("pending");
  expect(() => register("already-expired")).toThrow(/EXPIRED/);
  now = 1000;
  const cancelled = register("cancel-race");
  const third = actions.deliver(owner, cancelled.id);
  actions.cancel(owner, cancelled.id);
  release();
  expect((await third).state).toBe("cancelled");
  const denied = register("denied");
  approve = false;
  const fourth = actions.deliver(owner, denied.id);
  release();
  await expect(fourth).rejects.toThrow(/FORBIDDEN/);
  expect(calls).toBe(0);
  approve = true;
  const fifth = actions.deliver(owner, denied.id);
  release();
  expect((await fifth).state).toBe("sent");
  await actions.deliver(owner, denied.id);
  expect(calls).toBe(1);
  const different = service.submitCard(owner, {
    cardId: card.id,
    expectedRevision: 2,
    clientSubmitId: "other",
    values: { meal: "Rice" },
  });
  expect(() =>
    actions.register(owner, { submissionId: different.id, clientActionId: "denied" }),
  ).toThrow(/IDEMPOTENCY_CONFLICT/);
});
test("post-send SQLite failure leaves durable in-flight state; reopen/recovery never sends again", async () => {
  const { card, receipt } = submit();
  let calls = 0;
  const ports = {
    source: () => ({
      cardId: card.id,
      conversationId: "chat",
      version: "v1",
      trusted: true,
      expiresAt: Date.now() + 60000,
    }),
    authorize: async () => true,
    deliver: async (
      principal: typeof owner,
      input: { idempotencyKey: string; action: { id: string }; submission: { id: string } },
    ) => {
      expect(principal.ownerId).toBe("alice");
      expect(input.idempotencyKey).toBe(input.action.id);
      expect(input.submission.id).toBe(receipt.id);
      calls++;
      return { outcome: "sent" as const };
    },
  };
  let actions = new ExperienceActionService(db, ports);
  const action = actions.register(owner, { submissionId: receipt.id, clientActionId: "failure" });
  db.write((sql) =>
    sql.exec(
      "CREATE TRIGGER fail_sent BEFORE UPDATE ON experience_actions WHEN json_extract(NEW.payload, '$.state') = 'sent' BEGIN SELECT RAISE(ABORT, 'storage failure'); END",
    ),
  );
  await expect(actions.deliver(owner, action.id)).rejects.toThrow(/storage failure/);
  db.close();
  db = open();
  actions = new ExperienceActionService(db, ports);
  expect((await actions.deliver(owner, action.id)).state).toBe("in_flight");
  expect(actions.recoverInterrupted(owner)).toBe(1);
  expect((await actions.deliver(owner, action.id)).state).toBe("unknown");
  expect(calls).toBe(1);
});
