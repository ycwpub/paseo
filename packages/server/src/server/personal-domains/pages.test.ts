import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { PersonalDomains, personalDomainSchemas } from "./index.js";
import type { DomainPrincipal } from "../../../../protocol/src/personal-domains.js";

const owner: DomainPrincipal = {
  ownerId: "alice",
  actorId: "alice",
  scope: "personal",
  permissions: ["domains.read", "domains.write"],
};
const other: DomainPrincipal = { ...owner, ownerId: "bob", actorId: "bob" };
const identity = { id: "page", scopeId: "home" };
let directory: string;
let database: DaemonDatabase;
let service: PersonalDomains;
function reopen() {
  database = openDaemonDatabase({
    path: join(directory, "pages.sqlite"),
    modules: personalDomainSchemas,
    logger: createTestLogger(),
  });
  service = new PersonalDomains(database);
}
function createPage(id: string, principal = owner) {
  service.pages.create(principal, {
    id,
    expectedVersion: 0,
    title: id,
    scopeId: "home",
    elements: [{ key: "count", kind: "metric", label: "Count", value: 0 }],
    watch: null,
  });
  service.pages.keep(principal, { id, scopeId: "home", expectedVersion: 1 });
}
function write(id: string, at: string, pageId = "page", principal = owner) {
  return service.pages.writeReading(principal, {
    id,
    pageId,
    scopeId: "home",
    expectedVersion: 2,
    key: "count",
    value: 1,
    at,
  });
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "paseo-readings-pagination-"));
  reopen();
  createPage("page");
});
afterEach(() => {
  database.close();
  rmSync(directory, { recursive: true, force: true });
});

test("readings bound defaults and oversized limits and reject invalid pagination", () => {
  for (let n = 0; n < 510; n++)
    write(`reading-${String(n).padStart(3, "0")}`, "2026-12-12T12:00:00Z");
  expect(service.pages.readings(owner, identity)).toHaveLength(100);
  expect(service.pages.readings(owner, { ...identity, limit: 10000 })).toHaveLength(500);
  const seen: string[] = [];
  let afterReadingId: string | undefined;
  while (true) {
    const batch = service.pages.readings(owner, { ...identity, afterReadingId, limit: 73 });
    if (!batch.length) break;
    seen.push(...batch.map((item) => item.id));
    afterReadingId = batch[batch.length - 1].id;
  }
  expect(seen).toEqual(
    Array.from({ length: 510 }, (_, n) => `reading-${String(n).padStart(3, "0")}`),
  );
  for (const limit of [0, -1, 1.5, NaN, Infinity]) {
    expect(() => service.pages.readings(owner, { ...identity, limit })).toThrow("INVALID_INPUT");
  }
  expect(() => service.pages.readings(owner, { ...identity, afterReadingId: "" })).toThrow(
    "INVALID_INPUT",
  );
});

test("chronological reading keysets seek an index without sorting the history", () => {
  const ties = database.read((sql) =>
    sql
      .all<{ detail: string }>(
        "EXPLAIN QUERY PLAN SELECT * FROM pd_readings WHERE page_id=? AND julianday(at)=julianday(?) AND id>? ORDER BY id LIMIT ?",
        "page",
        "2026-12-12T12:00:00Z",
        "cursor",
        100,
      )
      .map((row) => row.detail)
      .join("\n"),
  );
  const later = database.read((sql) =>
    sql
      .all<{ detail: string }>(
        "EXPLAIN QUERY PLAN SELECT * FROM pd_readings WHERE page_id=? AND julianday(at)>julianday(?) ORDER BY julianday(at),id LIMIT ?",
        "page",
        "2026-12-12T12:00:00Z",
        100,
      )
      .map((row) => row.detail)
      .join("\n"),
  );
  expect(ties).toContain("pd_readings_chronological (page_id=? AND <expr>=? AND id>?)");
  expect(later).toContain("pd_readings_chronological (page_id=? AND <expr>>?)");
  expect(ties + later).not.toContain("TEMP B-TREE");
});

test("readings keysets use chronological instants and IDs across ties and SQLite reopen", () => {
  write("z-early", "2026-12-12T13:00:00+02:00");
  write("b-tie", "2026-12-12T13:00:00+01:00");
  write("a-tie", "2026-12-12T12:00:00Z");
  write("later", "2026-12-12T12:00:01Z");
  expect(service.pages.readings(owner, { ...identity, limit: 2 }).map((r) => r.id)).toEqual([
    "z-early",
    "a-tie",
  ]);
  write("backfill", "2026-12-12T10:00:00Z");
  write("c-tie", "2026-12-12T12:00:00Z");
  database.close();
  reopen();
  expect(
    service.pages
      .readings(owner, { ...identity, afterReadingId: "a-tie", limit: 2 })
      .map((r) => r.id),
  ).toEqual(["b-tie", "c-tie"]);
  expect(
    service.pages
      .readings(owner, { ...identity, afterReadingId: "c-tie", limit: 2 })
      .map((r) => r.id),
  ).toEqual(["later"]);
  expect(service.pages.readings(owner, { ...identity, afterReadingId: "later", limit: 2 })).toEqual(
    [],
  );
});

test("readings reject foreign owner, page and scope cursors before returning history", () => {
  createPage("other-page");
  createPage("bob-page", other);
  write("own", "2026-12-12T12:00:00Z");
  write("other-page-reading", "2026-12-12T12:00:00Z", "other-page");
  write("bob-reading", "2026-12-12T12:00:00Z", "bob-page", other);
  for (const afterReadingId of ["other-page-reading", "bob-reading", "missing"]) {
    expect(() => service.pages.readings(owner, { ...identity, afterReadingId })).toThrow(
      "INVALID_INPUT",
    );
  }
  expect(() => service.pages.readings(other, { ...identity, afterReadingId: "own" })).toThrow(
    "FORBIDDEN",
  );
  expect(() =>
    service.pages.readings(owner, { ...identity, scopeId: "elsewhere", afterReadingId: "own" }),
  ).toThrow("FORBIDDEN");
  expect(() => service.pages.readings({ ...owner, scope: "project" }, identity)).toThrow(
    "FORBIDDEN",
  );
});
