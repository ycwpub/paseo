import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import type { InboxEvent } from "@getpaseo/protocol/personal-inbox";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalInboxService, type PersonalInboxOptions } from "./service.js";
import { personalInboxSchema } from "./schema.js";
import { sourceKey } from "./store.js";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const close of cleanup.splice(0)) close();
});
const context = { ownerId: "alice", scopeId: "work" };
const source = { kind: "github", account: "me", item: "notification-1" };
const event: InboxEvent = {
  source,
  version: "v1",
  changedAt: 1,
  sourceUrl: "https://github.com/a/b/pull/1",
  body: "Please review",
  attachments: [],
  sourceTriage: { tier: "needs_you", reason: "review_requested" },
};

function setup(base: Partial<PersonalInboxOptions> = {}) {
  const directory = mkdtempSync(path.join(tmpdir(), "paseo-inbox-classify-"));
  let database: DaemonDatabase;
  const open = (extra: Partial<PersonalInboxOptions> = {}) => {
    database = openDaemonDatabase({
      path: path.join(directory, "inbox.db"),
      modules: [personalInboxSchema],
      logger: createTestLogger(),
    });
    return new PersonalInboxService({ database, now: () => 10, ...base, ...extra });
  };
  const inbox = open();
  cleanup.push(() => {
    database.close();
    rmSync(directory, { force: true, recursive: true });
  });
  return {
    inbox,
    reopen: (extra?: Partial<PersonalInboxOptions>) => {
      database.close();
      return open(extra);
    },
  };
}

it("stores the injected model tier, one-line summary and urgent flag with a triage revision", async () => {
  const { inbox } = setup({
    classifier: async (input) => {
      expect(input.previous).toBeNull();
      return {
        tier: "needs_you",
        reason: "addressed to owner",
        summary: "review the PR",
        urgent: true,
      };
    },
  });
  await inbox.ingestBatch({
    ...context,
    kind: source.kind,
    account: source.account,
    expectedCursor: null,
    cursor: "1",
    events: [event],
  });
  const item = inbox.list(context)[0]!;
  expect(item).toMatchObject({
    tier: "needs_you",
    classification: {
      by: "ai",
      summary: "review the PR",
      urgent: true,
      triageRev: 1,
    },
  });
});

it("consumes connector source triage when no classifier is configured instead of defaulting to FYI", async () => {
  const { inbox } = setup();
  await inbox.ingestBatch({
    ...context,
    kind: source.kind,
    account: source.account,
    expectedCursor: null,
    cursor: "1",
    events: [event],
  });
  expect(inbox.list(context)[0]).toMatchObject({
    tier: "needs_you",
    classification: { by: "connector", reason: "review_requested" },
  });
});

it("retriage re-sorts a provisional connector needs_you item once through the model", async () => {
  const { inbox, reopen } = setup();
  await inbox.ingestBatch({
    ...context,
    kind: source.kind,
    account: source.account,
    expectedCursor: null,
    cursor: "1",
    events: [event],
  });
  const key = sourceKey(source);
  expect(inbox.get({ ...context, key })!.classification.by).toBe("connector");
  const withModel = reopen({
    classifier: async (input) => {
      expect(input.previous).toBeTruthy();
      return { tier: "fyi", reason: "already handled", summary: "no action needed" };
    },
  });
  expect((await withModel.retriage(context)).retriaged).toEqual([key]);
  expect(withModel.get({ ...context, key })).toMatchObject({
    tier: "fyi",
    classification: { by: "ai", summary: "no action needed", triageRev: 1 },
  });
  expect((await withModel.retriage(context)).retriaged).toEqual([]);
});

it("rejects an invalid connector triage tier instead of silently guessing", async () => {
  const { inbox } = setup();
  await expect(
    inbox.ingestBatch({
      ...context,
      kind: source.kind,
      account: source.account,
      expectedCursor: null,
      cursor: "1",
      events: [
        { ...event, sourceTriage: { tier: "urgent", reason: "x" } } as unknown as InboxEvent,
      ],
    }),
  ).rejects.toThrow();
});
