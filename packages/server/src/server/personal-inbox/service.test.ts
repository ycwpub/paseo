import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { InboxBatch } from "@getpaseo/protocol/personal-inbox";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalInboxService } from "./service.js";
import { personalInboxSchema } from "./schema.js";
import { sourceKey } from "./store.js";

const directories: string[] = [];
const databases: DaemonDatabase[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function setup(options: Partial<import("./service.js").PersonalInboxOptions> = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-personal-inbox-"));
  directories.push(directory);
  const file = path.join(directory, "inbox.db");
  function open() {
    const database = openDaemonDatabase({
      path: file,
      modules: [personalInboxSchema],
      logger: createTestLogger(),
    });
    databases.push(database);
    return new PersonalInboxService({ database, now: () => 1200, ...options });
  }
  return { inbox: open(), open, close: () => databases.pop()!.close() };
}

const context = { ownerId: "alice", scopeId: "personal" };
const source = { kind: "mail", account: "work", item: "message-1" };
function event(version = "v1", changedAt = 1000) {
  return {
    source,
    version,
    changedAt,
    sourceUrl: "https://mail.example/1",
    body: "Please review",
    attachments: [
      {
        id: "a1",
        name: "report.pdf",
        mediaType: "application/pdf",
        url: "file:///private/report.pdf",
      },
    ],
  };
}
function batch(version = "v1", changedAt = 1000) {
  return {
    ...context,
    kind: "mail",
    account: "work",
    expectedCursor: null,
    cursor: "page-1",
    events: [event(version, changedAt)],
  };
}

it("retains source content, deduplicates replay and survives a physical SQLite reopen", async () => {
  const fixture = setup();
  expect(await fixture.inbox.ingestBatch(batch())).toEqual({ ingested: 1, replayed: 0 });
  expect(await fixture.inbox.ingestBatch(batch())).toEqual({ ingested: 0, replayed: 1 });
  const items = fixture.inbox.list(context);
  expect(items).toHaveLength(1);
  expect(items[0]).toMatchObject({
    ...event(),
    ownerId: "alice",
    scopeId: "personal",
    done: null,
    draft: null,
  });
  expect(fixture.inbox.getCursor({ ...context, kind: "mail", account: "work" })).toBe("page-1");
  fixture.close();
  const reopened = fixture.open();
  expect(reopened.list(context)).toEqual(items);
  expect(reopened.history({ ...context, key: items[0]!.key })).toHaveLength(1);
});

it("fails classification explicitly and leaves the whole batch and cursor unchanged", async () => {
  let calls = 0;
  const { inbox } = setup({
    classifier: async () => {
      calls++;
      if (calls === 2) throw new Error("classifier offline");
      return { tier: "needs_you", reason: "request addressed to owner" };
    },
  });
  const second = { ...event(), source: { ...source, item: "message-2" } };
  await expect(inbox.ingestBatch({ ...batch(), events: [event(), second] })).rejects.toMatchObject({
    code: "CLASSIFIER_FAILED",
  });
  expect(inbox.list(context)).toEqual([]);
  expect(inbox.getCursor({ ...context, kind: "mail", account: "work" })).toBeNull();
});

it("isolates owners and scopes even with identical source keys", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch(batch());
  await inbox.ingestBatch({
    ...batch(),
    ownerId: "bob",
    events: [{ ...event(), body: "Bob only" }],
  });
  await inbox.ingestBatch({
    ...batch(),
    scopeId: "health",
    events: [{ ...event(), body: "Health only" }],
  });
  expect(inbox.list(context).map((item) => item.body)).toEqual(["Please review"]);
  expect(inbox.list({ ...context, ownerId: "bob" }).map((item) => item.body)).toEqual(["Bob only"]);
  expect(
    inbox.history({ ...context, ownerId: "nobody", key: inbox.list(context)[0]!.key }),
  ).toEqual([]);
});

it("rejects source mismatch and immutable version collisions without advancing the cursor", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch(batch());
  await expect(
    inbox.ingestBatch({
      ...batch(),
      expectedCursor: "page-1",
      cursor: "page-2",
      events: [{ ...event(), body: "changed without a version" }],
    }),
  ).rejects.toMatchObject({ code: "VERSION_COLLISION" });
  await expect(
    inbox.ingestBatch({
      ...batch(),
      events: [{ ...event(), source: { ...source, account: "other" } }],
    }),
  ).rejects.toMatchObject({ code: "SOURCE_MISMATCH" });
  expect(inbox.getCursor({ ...context, kind: "mail", account: "work" })).toBe("page-1");
});

it("uses ordered rules, preserves manual overrides and exposes folders and mute", async () => {
  const { inbox } = setup({
    classifier: async () => {
      throw new Error("must not call AI");
    },
  });
  inbox.configureRules({
    ...context,
    rules: [
      { id: "first", bodyIncludes: "review", tier: "needs_you" },
      { id: "second", kind: "mail", tier: "noise" },
    ],
  });
  await inbox.ingestBatch(batch());
  const key = inbox.list(context)[0]!.key;
  expect(inbox.list(context)[0]).toMatchObject({
    tier: "needs_you",
    classification: { by: "rule", reason: "first" },
  });
  inbox.createFolder({ ...context, id: "urgent", name: "Urgent" });
  inbox.updateItem({
    ...context,
    key,
    expectedVersion: "v1",
    tier: "fyi",
    folderId: "urgent",
    muted: true,
  });
  await inbox.ingestBatch({ ...batch("v2", 2000), expectedCursor: "page-1", cursor: "page-2" });
  expect(inbox.list(context)[0]).toMatchObject({
    tier: "fyi",
    manualTier: "fyi",
    folderId: "urgent",
    muted: true,
  });
  expect(inbox.folders(context)).toEqual([{ id: "urgent", name: "Urgent" }]);
  expect(inbox.journal(context).map((op) => op.kind)).toEqual([
    "rules",
    "ingest",
    "folder",
    "update",
    "ingest",
  ]);
});

it("invalidates Done and drafts for new versions and refuses stale mutations or old Undo", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch(batch());
  const key = inbox.list(context)[0]!.key;
  const target = { ...context, key, expectedVersion: "v1" };
  inbox.saveDraft({ ...target, body: "Approved" });
  inbox.batchDone({ ...context, actionId: "done-1", targets: [{ key, expectedVersion: "v1" }] });
  expect(inbox.list(context)[0]).toMatchObject({
    done: { actionId: "done-1", at: 1200 },
    draft: { version: "v1" },
  });
  await inbox.ingestBatch({ ...batch("v2", 2000), expectedCursor: "page-1", cursor: "page-2" });
  expect(inbox.list(context)[0]).toMatchObject({ version: "v2", done: null, draft: null });
  expect(() => inbox.saveDraft({ ...target, body: "stale" })).toThrowError(
    "source version changed",
  );
  expect(() => inbox.updateItem({ ...target, muted: true })).toThrowError("source version changed");
  expect(() => inbox.undo({ ...context, actionId: "done-1" })).toThrowError("no longer owns");
  expect(inbox.list(context)[0]).toMatchObject({
    version: "v2",
    done: null,
    body: "Please review",
  });
});

it("batch Done is atomic and replay-safe, and Undo only changes the corresponding Done fields", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch({
    ...batch(),
    events: [event(), { ...event(), source: { ...source, item: "2" } }],
  });
  const [one, two] = inbox.list(context);
  const targets = [
    { key: one!.key, expectedVersion: "v1" },
    { key: two!.key, expectedVersion: "bad" },
  ];
  expect(() => inbox.batchDone({ ...context, actionId: "atomic", targets })).toThrowError(
    "source version changed",
  );
  expect(inbox.list(context).map((item) => item.done)).toEqual([null, null]);
  const input = {
    ...context,
    actionId: "atomic",
    targets: targets.map((target) => ({ key: target.key, expectedVersion: "v1" })),
  };
  const result = inbox.batchDone(input);
  expect(inbox.batchDone(input)).toEqual(result);
  inbox.updateItem({ ...context, key: one!.key, expectedVersion: "v1", tier: "noise" });
  expect(() => inbox.undo({ ...context, actionId: "atomic" })).toThrowError("revision");
  expect(inbox.list(context).map((item) => item.done!.actionId)).toEqual(["atomic", "atomic"]);
  inbox.batchDone({ ...input, actionId: "current" });
  inbox.undo({ ...context, actionId: "current" });
  inbox.batchDone({ ...input, actionId: "undoable" });
  inbox.undo({ ...context, actionId: "undoable" });
  // Undo restores the state before its operation, not an unrelated older Done.
  expect(inbox.list(context).map((item) => item.done!.actionId)).toEqual(["atomic", "atomic"]);
  const fresh = setup().inbox;
  await fresh.ingestBatch({
    ...batch(),
    events: [event(), { ...event(), source: { ...source, item: "2" } }],
  });
  fresh.batchDone(input);
  fresh.undo({ ...context, actionId: "atomic" });
  expect(fresh.list(context).map((item) => item.done)).toEqual([null, null]);
  expect(inbox.list(context)[0]!.tier).toBe("noise");
  expect(fresh.undo({ ...context, actionId: "atomic" })).toEqual({
    actionId: "atomic",
    undone: true,
  });
  fresh.batchDone({ ...input, actionId: "newer-done" });
  expect(fresh.undo({ ...context, actionId: "atomic" })).toEqual({
    actionId: "atomic",
    undone: true,
  });
  expect(fresh.list(context).map((item) => item.done!.actionId)).toEqual([
    "newer-done",
    "newer-done",
  ]);
  expect(() => inbox.undo({ ...context, ownerId: "bob", actionId: "newer-done" })).toThrowError(
    "not found",
  );
});

it("merge and unmerge preserve independently arriving source versions and membership", async () => {
  const fixture = setup();
  const { inbox } = fixture;
  await inbox.ingestBatch({
    ...batch(),
    events: [event(), { ...event(), source: { ...source, item: "2" } }],
  });
  const targets = inbox
    .list(context)
    .map((item) => ({ key: item.key, expectedVersion: item.version }));
  const result = inbox.merge({ ...context, actionId: "merge-1", targets });
  expect(inbox.list(context)).toHaveLength(1);
  expect(inbox.get({ ...context, key: result.survivorKey })!.members).toHaveLength(1);
  await inbox.ingestBatch({ ...batch("v2", 2000), expectedCursor: "page-1", cursor: "page-2" });
  fixture.close();
  const reopened = fixture.open();
  reopened.unmerge({ ...context, actionId: "merge-1" });
  expect(reopened.list(context)).toHaveLength(2);
  expect(reopened.history({ ...context, key: sourceKey(source) })).toHaveLength(2);
  expect(
    reopened
      .list(context)
      .map((item) => item.version)
      .sort(),
  ).toEqual(["v1", "v2"]);
});

it("preserves immutable raw payloads and attachment metadata, with resumable version history", async () => {
  const { inbox } = setup();
  const original = {
    ...event(),
    raw: { headers: { subject: "Review" }, text: "original MIME" },
    attachments: [
      { ...event().attachments[0]!, size: 42, digest: "sha256:abc", sourceRef: "part-1" },
    ],
  };
  await inbox.ingestBatch({ ...batch(), events: [original] });
  await inbox.ingestBatch({ ...batch("v2", 2000), expectedCursor: "page-1", cursor: "page-2" });
  const key = sourceKey(source);
  const first = inbox.historyPage({ ...context, key, limit: 1 });
  expect(first.entries[0]!.event.version).toBe("v2");
  const second = inbox.historyPage({
    ...context,
    key,
    limit: 1,
    beforeSequence: first.nextBeforeSequence!,
  });
  expect(second.entries[0]!.event).toEqual(original);
  expect(inbox.getVersion({ ...context, key, version: "v1" })).toEqual(original);
  expect(second.nextBeforeSequence).toBeNull();
});

it("commits multiple versions of one origin atomically, including duplicate events", async () => {
  const { inbox } = setup();
  expect(
    await inbox.ingestBatch({ ...batch(), events: [event(), event(), event("v2", 2000)] }),
  ).toEqual({ ingested: 2, replayed: 1 });
  expect(inbox.list(context)[0]).toMatchObject({ version: "v2", revision: 2 });
  expect(await inbox.ingestBatch({ ...batch(), events: [event(), event("v2", 2000)] })).toEqual({
    ingested: 0,
    replayed: 2,
  });
  await expect(
    inbox.ingestBatch({
      ...batch(),
      expectedCursor: "page-1",
      cursor: "page-2",
      events: [event("v3", 3000), { ...event("v3", 3000), body: "collision" }],
    }),
  ).rejects.toMatchObject({ code: "VERSION_COLLISION" });
  expect(inbox.list(context)[0]!.version).toBe("v2");
  expect(inbox.history({ ...context, key: sourceKey(source) })).toHaveLength(2);
});

it("clearing an override immediately reapplies ordered rules and Undo restores the override", async () => {
  const { inbox } = setup();
  inbox.configureRules({ ...context, rules: [{ id: "mail", kind: "mail", tier: "needs_you" }] });
  await inbox.ingestBatch(batch());
  const target = { ...context, key: sourceKey(source), expectedVersion: "v1" };
  inbox.updateItem({ ...target, tier: "noise" });
  const reset = inbox.updateItem({ ...target, tier: null });
  expect(reset).toMatchObject({
    manualTier: null,
    tier: "needs_you",
    classification: { by: "rule" },
  });
  const actionId = inbox.journal(context).at(-1)!.actionId;
  inbox.undo({ ...context, actionId });
  expect(inbox.get(target)).toMatchObject({ manualTier: "noise", tier: "noise" });
});

it("rejects stale revisions for same-version edits, Done and merge Undo", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch({
    ...batch(),
    events: [event(), { ...event(), source: { ...source, item: "2" } }],
  });
  const item = inbox.list(context)[0]!;
  const target = {
    ...context,
    key: item.key,
    expectedVersion: item.version,
    expectedRevision: item.revision,
  };
  inbox.updateItem({ ...target, muted: true });
  expect(() => inbox.saveDraft({ ...target, body: "stale" })).toThrowError("revision");
  expect(() => inbox.batchDone({ ...context, actionId: "stale", targets: [target] })).toThrowError(
    "revision",
  );
  const targets = inbox
    .list(context)
    .map((row) => ({ key: row.key, expectedVersion: row.version, expectedRevision: row.revision }));
  inbox.merge({ ...context, actionId: "merge", targets });
  const survivor = inbox.list(context)[0]!;
  inbox.updateItem({ ...context, key: survivor.key, expectedVersion: "v1", muted: false });
  expect(() => inbox.undo({ ...context, actionId: "merge" })).toThrowError("revision");
  expect(inbox.list(context)).toHaveLength(1);
  inbox.unmerge({ ...context, actionId: "merge" });
  expect(inbox.list(context)).toHaveLength(2);
});

it("filters boolean mute in real SQLite and exposes stable list and journal pagination", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch({
    ...batch(),
    events: [event(), { ...event(), source: { ...source, item: "2" } }],
  });
  const first = inbox.listPage({ ...context, limit: 1 });
  expect(first.items).toHaveLength(1);
  expect(
    inbox.listPage({ ...context, limit: 1, afterKey: first.nextAfterKey! }).nextAfterKey,
  ).toBeNull();
  inbox.updateItem({ ...context, key: first.items[0]!.key, expectedVersion: "v1", muted: true });
  expect(inbox.list({ ...context, muted: true })).toHaveLength(1);
  const journal = inbox.journal({ ...context, limit: 1 });
  expect(inbox.journal({ ...context, afterSequence: journal[0]!.sequence })).toHaveLength(2);
});

it("does not mistake an unrelated action occupying an Undo ID for a completed Undo", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch(batch());
  const targets = [{ key: sourceKey(source), expectedVersion: "v1" }];
  inbox.batchDone({ ...context, actionId: "done", targets });
  inbox.batchDone({ ...context, actionId: JSON.stringify(["undo", "done"]), targets });
  expect(() => inbox.undo({ ...context, actionId: "done" })).toThrowError("another operation");
  expect(() =>
    inbox.undo({ ...context, actionId: inbox.journal(context)[0]!.actionId }),
  ).toThrowError("cannot be undone");
});

it("provides mutation receipts for parent UI Undo without changing the existing item API", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch(batch());
  const input = { ...context, key: sourceKey(source), expectedVersion: "v1" };
  const update = inbox.updateItemWithReceipt({ ...input, muted: true });
  expect(update.item.muted).toBe(true);
  inbox.undo({ ...context, actionId: update.actionId });
  const draft = inbox.saveDraftWithReceipt({ ...input, body: "reply" });
  expect(draft.item.draft!.body).toBe("reply");
  inbox.undo({ ...context, actionId: draft.actionId });
  expect(inbox.get(input)).toMatchObject({ muted: false, draft: null });
});

it("merges existing groups only with explicit versions for all sources and splits back to their previous groups", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch({
    ...batch(),
    events: [
      event(),
      { ...event(), source: { ...source, item: "2" } },
      { ...event(), source: { ...source, item: "3" } },
    ],
  });
  const initial = inbox.list(context);
  inbox.merge({
    ...context,
    actionId: "first",
    targets: initial.slice(0, 2).map((item) => ({ key: item.key, expectedVersion: "v1" })),
  });
  const roots = inbox.list(context);
  expect(() =>
    inbox.merge({
      ...context,
      actionId: "missing-member",
      targets: roots.map((item) => ({ key: item.key, expectedVersion: "v1" })),
    }),
  ).toThrowError("every merged source");
  inbox.merge({
    ...context,
    actionId: "second",
    targets: inbox
      .list({ ...context, includeMerged: true })
      .map((item) => ({ key: item.key, expectedVersion: "v1", expectedRevision: item.revision })),
  });
  expect(inbox.list(context)).toHaveLength(1);
  inbox.unmerge({ ...context, actionId: "second" });
  expect(inbox.list(context)).toHaveLength(2);
  inbox.unmerge({ ...context, actionId: "first" });
  expect(inbox.list(context)).toHaveLength(3);
});

it("restores a same-version automatic AI decision when a manual override is cleared", async () => {
  const { inbox } = setup({
    classifier: async () => ({ tier: "needs_you", reason: "direct request" }),
  });
  await inbox.ingestBatch(batch());
  const target = { ...context, key: sourceKey(source), expectedVersion: "v1" };
  inbox.updateItem({ ...target, tier: "noise" });
  expect(inbox.updateItem({ ...target, tier: null })).toMatchObject({
    tier: "needs_you",
    classification: { by: "ai" },
  });
  inbox.updateItem({ ...target, tier: "noise" });
  await inbox.ingestBatch({ ...batch("v2", 2000), expectedCursor: "page-1", cursor: "page-2" });
  expect(inbox.updateItem({ ...target, expectedVersion: "v2", tier: null })).toMatchObject({
    tier: "fyi",
    classification: { by: "default" },
  });
});

it("rolls back all Undo writes if a later target has an intervening revision", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch({
    ...batch(),
    events: [event(), { ...event(), source: { ...source, item: "2" } }],
  });
  const targets = inbox.list(context).map((item) => ({ key: item.key, expectedVersion: "v1" }));
  inbox.batchDone({ ...context, actionId: "done", targets });
  inbox.updateItem({ ...context, ...targets[1]!, muted: true });
  expect(() => inbox.undo({ ...context, actionId: "done" })).toThrowError("revision");
  expect(inbox.list(context).map((item) => item.done!.actionId)).toEqual(["done", "done"]);
});

it("replayed old Done never completes a newer source version", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch(batch());
  const input = {
    ...context,
    actionId: "done",
    targets: [{ key: sourceKey(source), expectedVersion: "v1" }],
  };
  const receipt = inbox.batchDone(input);
  await inbox.ingestBatch({ ...batch("v2", 2000), expectedCursor: "page-1", cursor: "page-2" });
  expect(inbox.batchDone(input)).toEqual(receipt);
  expect(inbox.get({ ...context, key: sourceKey(source) })).toMatchObject({
    version: "v2",
    done: null,
  });
});

it("normalizes optional undefined fields for physical replay and rejects non-JSON raw data", async () => {
  const fixture = setup();
  const input = {
    ...batch(),
    events: [{ ...event(), raw: undefined, provenance: { sender: undefined } }],
  };
  await fixture.inbox.ingestBatch(input);
  fixture.close();
  const reopened = fixture.open();
  expect(await reopened.ingestBatch(input)).toEqual({ ingested: 0, replayed: 1 });
  const invalid: unknown = {
    ...batch("v2", 2000),
    expectedCursor: "page-1",
    cursor: "page-2",
    events: [{ ...event("v2", 2000), raw: { impossible: BigInt(1) } }],
  };
  await expect(reopened.ingestBatch(invalid as InboxBatch)).rejects.toThrow();
  expect(reopened.getCursor({ ...context, kind: "mail", account: "work" })).toBe("page-1");
});
