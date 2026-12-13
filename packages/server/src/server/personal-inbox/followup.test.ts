import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { InboxEvent } from "@getpaseo/protocol/personal-inbox";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalInboxService, type PersonalInboxOptions } from "./service.js";
import type { InboxFollowupAdapter } from "./followup.js";
import { personalInboxSchema } from "./schema.js";
import { sourceKey } from "./store.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
const context = { ownerId: "alice", scopeId: "work" };
const source = { kind: "github", account: "me", item: "notification-1" };
const key = sourceKey(source);
function event(version = "v1", changedAt = 1, extra: Partial<InboxEvent> = {}) {
  return {
    source,
    version,
    changedAt,
    sourceUrl: "https://github.com/a/b/pull/1",
    body: "Please review",
    attachments: [],
    ...extra,
  };
}
async function ingest(inbox: PersonalInboxService, version = "v1", changedAt = 1, extra = {}) {
  return inbox.ingestBatch({
    ...context,
    kind: source.kind,
    account: source.account,
    expectedCursor: version === "v1" ? null : "c1",
    cursor: version === "v1" ? "c1" : "c2",
    events: [event(version, changedAt, extra)],
  });
}

function setup(options: Partial<PersonalInboxOptions> = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-inbox-followup-"));
  let database: DaemonDatabase;
  const open = () => {
    database = openDaemonDatabase({
      path: path.join(directory, "inbox.db"),
      modules: [personalInboxSchema],
      logger: createTestLogger(),
    });
    return new PersonalInboxService({ database, now: () => 10, ...options });
  };
  const inbox = open();
  cleanup.push(() => {
    database.close();
    rmSync(directory, { force: true, recursive: true });
  });
  return {
    inbox,
    reopen: () => {
      database.close();
      return open();
    },
  };
}

it("settles an item whose new source version reports an explicit settlement", async () => {
  const { inbox } = setup();
  await ingest(inbox, "v1", 1);
  expect(inbox.get({ ...context, key })!.done).toBeNull();
  await ingest(inbox, "v2", 2, { settlement: "merged" });
  const item = inbox.get({ ...context, key })!;
  expect(item.version).toBe("v2");
  expect(item.done).toMatchObject({ version: "v2" });
  expect(item.tier).toBe("fyi");
});

it("forwards to every waiting target with partial failure reflected in custody, not a whole-run abort", async () => {
  const sent: string[] = [];
  const adapter: InboxFollowupAdapter = {
    matchWaiting: async () => [
      { targetType: "task", targetId: "task-1" },
      { targetType: "task", targetId: "task-2" },
    ],
    deliver: async (input) => {
      sent.push(input.target.targetId);
      return input.target.targetId === "task-2"
        ? { status: "failed", error: "agent offline" }
        : { status: "succeeded", externalId: `sent-${input.target.targetId}` };
    },
  };
  const { inbox } = setup({ followupAdapter: adapter });
  await ingest(inbox);
  const result = await inbox.followup({ ...context, key, expectedVersion: "v1" });
  expect(sent.sort()).toEqual(["task-1", "task-2"]);
  expect(result.deliveries.map((d) => d.status)).toEqual(["succeeded", "failed"]);
  const item = inbox.get({ ...context, key })!;
  expect(item.follow).toMatchObject({ status: "waiting", version: "v1" });
  expect(inbox.followups({ ...context, key })).toHaveLength(2);
});

it("manual completion overrides follow-up and re-running is idempotent", async () => {
  const sent: string[] = [];
  const adapter: InboxFollowupAdapter = {
    matchWaiting: async () => [{ targetType: "agent", targetId: "agent-1" }],
    deliver: async (input) => {
      sent.push(input.target.targetId);
      return { status: "succeeded", externalId: "sent" };
    },
  };
  const { inbox, reopen } = setup({ followupAdapter: adapter });
  await ingest(inbox);
  const first = await inbox.followup({ ...context, key, expectedVersion: "v1" });
  expect(first.deliveries[0]!.status).toBe("succeeded");
  const reopened = reopen();
  const again = await reopened.followup({ ...context, key, expectedVersion: "v1" });
  expect(again.deliveries[0]!.status).toBe("succeeded");
  expect(sent).toHaveLength(1); // idempotent: no second deliver
  reopened.batchDone({ ...context, actionId: "done-1", targets: [{ key, expectedVersion: "v1" }] });
  const item = reopened.get({ ...context, key })!;
  const afterDone = await reopened.followup({
    ...context,
    key,
    expectedVersion: "v1",
    expectedRevision: item.revision,
  });
  expect(afterDone.deliveries).toEqual([]);
  expect(sent).toHaveLength(1);
});

it("a new source version mints a fresh follow-up and never replays the old operation", async () => {
  const sent: string[] = [];
  const adapter: InboxFollowupAdapter = {
    matchWaiting: async () => [{ targetType: "task", targetId: "task-1" }],
    deliver: async (input) => {
      sent.push(input.item.version);
      return { status: "succeeded", externalId: `sent-${input.item.version}` };
    },
  };
  const { inbox, reopen } = setup({ followupAdapter: adapter });
  await ingest(inbox, "v1", 1);
  await inbox.followup({ ...context, key, expectedVersion: "v1" });
  await ingest(inbox, "v2", 2);
  const reopened = reopen();
  const result = await reopened.followup({ ...context, key, expectedVersion: "v2" });
  expect(sent).toEqual(["v1", "v2"]);
  expect(result.deliveries[0]!.version).toBe("v2");
  const chain = reopened.followups({ ...context, key });
  expect(chain.map((f) => f.version).sort()).toEqual(["v1", "v2"]);
});

it("unknown delivery results are durable, never resent, and settled only by receipt reconciliation", async () => {
  let calls = 0;
  let resolved: { status: "succeeded"; externalId: string } | null = null;
  const adapter: InboxFollowupAdapter = {
    matchWaiting: async () => [{ targetType: "task", targetId: "task-1" }],
    deliver: async () => {
      calls++;
      throw new Error("connection lost after send");
    },
    reconcile: async () => resolved,
  };
  const { inbox, reopen } = setup({ followupAdapter: adapter });
  await ingest(inbox);
  const first = await inbox.followup({ ...context, key, expectedVersion: "v1" });
  expect(first.deliveries[0]!.status).toBe("unknown");
  const reopened = reopen();
  const again = await reopened.followup({ ...context, key, expectedVersion: "v1" });
  expect(again.deliveries[0]!.status).toBe("unknown");
  expect(calls).toBe(1); // never resent under another follow-up pass
  const actionId = first.deliveries[0]!.actionId;
  await reopened.reconcileFollowup({ ...context, actionId });
  expect(reopened.getOperation({ ...context, actionId })!.status).toBe("unknown");
  resolved = { status: "succeeded", externalId: "found-remotely" };
  await reopened.reconcileFollowup({ ...context, actionId });
  expect(reopened.getOperation({ ...context, actionId })).toMatchObject({
    status: "succeeded",
    externalId: "found-remotely",
  });
  expect(calls).toBe(1);
});
