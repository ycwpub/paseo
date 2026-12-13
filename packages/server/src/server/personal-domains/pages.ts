import { z } from "zod";
import {
  PageSchema,
  CreatePageSchema,
  PageIdentitySchema,
  ListPageReadingsSchema,
  PageMutationSchema,
  PagePatchSchema,
  WriteReadingSchema,
  PageReadingSchema,
  PageAlertSchema,
  RestorePageSchema,
  PausePageSchema,
  BindPageRoutineSchema,
  DomainId,
  type Page,
  type PageReading,
  type DomainPrincipal,
} from "../../../../protocol/src/personal-domains.js";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";
import {
  DomainService,
  access,
  parse,
  owned,
  version,
  available,
  fail,
  removeRow,
  type DomainOptions,
} from "./core.js";
import { ownerOnly } from "./books.js";

interface PageRow {
  id: string;
  owner_id: string;
  version: number;
  title: string;
  scope_id: string;
  elements: string;
  watch: string | null;
  status: Page["status"];
  paused: number;
  routine_id: string | null;
}
interface ReadingRow {
  id: string;
  page_id: string;
  key: string;
  value: number;
  at: string;
  routine_id: string | null;
}
function decode(r: PageRow): Page {
  return PageSchema.parse({
    id: r.id,
    ownerId: r.owner_id,
    version: r.version,
    title: r.title,
    scopeId: r.scope_id,
    elements: JSON.parse(r.elements),
    watch: r.watch ? JSON.parse(r.watch) : null,
    status: r.status,
    paused: !!r.paused,
    routineId: r.routine_id,
  });
}
function reading(r: ReadingRow): PageReading {
  return PageReadingSchema.parse({
    id: r.id,
    pageId: r.page_id,
    key: r.key,
    value: r.value,
    at: r.at,
    routineId: r.routine_id,
  });
}
function readPage(sql: ReadSql, p: DomainPrincipal, id: string, scopeId: string): Page {
  const page = decode(owned(sql.get<PageRow>("SELECT * FROM pd_pages WHERE id=?", id), p));
  if (page.scopeId !== scopeId) fail("FORBIDDEN");
  return page;
}
function validate(page: Page): void {
  if (page.watch && !page.elements.some((e) => e.key === page.watch!.key && e.kind === "metric"))
    fail("INVALID_INPUT", "Watch needs a metric element");
}
function writable(page: Page): void {
  if (page.status !== "kept") fail("NOT_KEPT");
  if (page.paused) fail("PAUSED");
}
function snapshot(sql: WriteSql, page: Page): void {
  sql.run(
    "INSERT INTO pd_page_versions VALUES(?,?,?,?,?)",
    page.id,
    page.version,
    page.title,
    JSON.stringify(page.elements),
    page.watch ? JSON.stringify(page.watch) : null,
  );
}
function save(sql: WriteSql, old: Page, next: Page): Page {
  validate(next);
  if (
    sql.run(
      "UPDATE pd_pages SET version=?,title=?,elements=?,watch=?,status=?,paused=?,routine_id=? WHERE id=? AND version=?",
      next.version,
      next.title,
      JSON.stringify(next.elements),
      next.watch ? JSON.stringify(next.watch) : null,
      next.status,
      +next.paused,
      next.routineId,
      next.id,
      old.version,
    ).changes !== 1
  )
    fail("CONFLICT");
  snapshot(sql, next);
  if (JSON.stringify(old.watch) !== JSON.stringify(next.watch))
    sql.run("DELETE FROM pd_alert_state WHERE page_id=?", next.id);
  return next;
}

export class PageService extends DomainService {
  constructor(database: DaemonDatabase, options: DomainOptions = {}) {
    super(database, options);
    // Raw ISO timestamps with different offsets cannot index chronological order.
    database.write((sql) => {
      sql.exec(
        "CREATE INDEX IF NOT EXISTS pd_readings_chronological ON pd_readings(page_id, julianday(at), id)",
      );
    });
  }
  create(p: DomainPrincipal, input: unknown): Page {
    access(p, true);
    const i = parse(CreatePageSchema, input);
    const { expectedVersion: _expected, ...fields } = i;
    const page: Page = {
      ...fields,
      ownerId: p.ownerId,
      version: 1,
      status: "draft",
      paused: false,
      routineId: null,
    };
    validate(page);
    return this.database.write((sql) => {
      available(sql, "pd_pages", page.id);
      sql.run(
        "INSERT INTO pd_pages VALUES(?,?,?,?,?,?,?,?,?,?)",
        page.id,
        p.ownerId,
        1,
        page.title,
        page.scopeId,
        JSON.stringify(page.elements),
        page.watch ? JSON.stringify(page.watch) : null,
        page.status,
        0,
        null,
      );
      snapshot(sql, page);
      return page;
    });
  }
  get(p: DomainPrincipal, input: unknown): Page {
    access(p);
    const i = parse(PageIdentitySchema, input);
    return this.database.read((sql) => readPage(sql, p, i.id, i.scopeId));
  }
  list(p: DomainPrincipal, input: unknown): Page[] {
    access(p);
    const i = parse(z.strictObject({ scopeId: DomainId }), input);
    return this.database.read((sql) =>
      sql
        .all<PageRow>(
          "SELECT * FROM pd_pages WHERE owner_id=? AND scope_id=? ORDER BY id",
          p.ownerId,
          i.scopeId,
        )
        .map(decode),
    );
  }
  keep(p: DomainPrincipal, input: unknown): Page {
    access(p, true);
    ownerOnly(p);
    const i = parse(PageMutationSchema, input);
    return this.database.write((sql) => {
      const old = readPage(sql, p, i.id, i.scopeId);
      version(old.version, i.expectedVersion);
      if (old.status === "kept") return old;
      return save(sql, old, {
        ...old,
        status: "kept",
        version: old.version + 1,
      });
    });
  }
  patch(p: DomainPrincipal, input: unknown): Page {
    access(p, true);
    const i = parse(PagePatchSchema, input);
    return this.database.write((sql) => {
      const old = readPage(sql, p, i.id, i.scopeId);
      version(old.version, i.expectedVersion);
      writable(old);
      if (p.actorId !== p.ownerId && (i.title !== undefined || i.watch !== undefined))
        fail("FORBIDDEN", "Page definitions require the owner");
      if (old.routineId && p.actorId !== p.ownerId && p.actorId !== old.routineId)
        fail("FORBIDDEN", "Routine mismatch");
      const patches = new Map((i.elements ?? []).map((e) => [e.key, e.value]));
      if (
        patches.size !== (i.elements?.length ?? 0) ||
        [...patches.keys()].some((key) => !old.elements.some((e) => e.key === key))
      )
        fail("INVALID_INPUT", "Duplicate or unknown element");
      const elements = old.elements.map((e) => {
        if (!patches.has(e.key)) return e;
        const value = patches.get(e.key)!;
        if (typeof value !== typeof e.value) fail("INVALID_INPUT", "Element type mismatch");
        return { ...e, value };
      });
      const next = parse(PageSchema, {
        ...old,
        title: i.title ?? old.title,
        elements,
        watch: i.watch === undefined ? old.watch : i.watch,
        version: old.version + 1,
      });
      return save(sql, old, next);
    });
  }
  restore(p: DomainPrincipal, input: unknown): Page {
    access(p, true);
    ownerOnly(p);
    const i = parse(RestorePageSchema, input);
    return this.database.write((sql) => {
      const old = readPage(sql, p, i.id, i.scopeId);
      version(old.version, i.expectedVersion);
      writable(old);
      const previous = sql.get<{
        title: string;
        elements: string;
        watch: string | null;
      }>("SELECT * FROM pd_page_versions WHERE id=? AND version=?", old.id, i.restoreVersion);
      if (!previous) fail("NOT_FOUND");
      // Definition history is independent of live readings and routine/alert delivery history.
      return save(sql, old, {
        ...old,
        title: previous.title,
        elements: JSON.parse(previous.elements),
        watch: previous.watch ? JSON.parse(previous.watch) : null,
        version: old.version + 1,
      });
    });
  }
  history(p: DomainPrincipal, input: unknown) {
    access(p);
    const i = parse(PageIdentitySchema, input);
    return this.database.read((sql) => {
      readPage(sql, p, i.id, i.scopeId);
      return sql
        .all<{
          version: number;
          title: string;
          elements: string;
          watch: string | null;
        }>("SELECT * FROM pd_page_versions WHERE id=? ORDER BY version", i.id)
        .map((r) => ({
          version: r.version,
          title: r.title,
          elements: JSON.parse(r.elements) as Page["elements"],
          watch: r.watch ? (JSON.parse(r.watch) as Page["watch"]) : null,
        }));
    });
  }
  pause(p: DomainPrincipal, input: unknown): Page {
    access(p, true);
    ownerOnly(p);
    const i = parse(PausePageSchema, input);
    return this.database.write((sql) => {
      const old = readPage(sql, p, i.id, i.scopeId);
      version(old.version, i.expectedVersion);
      if (old.status !== "kept") fail("NOT_KEPT");
      return save(sql, old, {
        ...old,
        paused: i.paused,
        version: old.version + 1,
      });
    });
  }
  bindRoutine(p: DomainPrincipal, input: unknown): Page {
    access(p, true);
    ownerOnly(p);
    const i = parse(BindPageRoutineSchema, input);
    return this.database.write((sql) => {
      const old = readPage(sql, p, i.id, i.scopeId);
      version(old.version, i.expectedVersion);
      writable(old);
      return save(sql, old, {
        ...old,
        routineId: i.routineId,
        version: old.version + 1,
      });
    });
  }
  writeReading(p: DomainPrincipal, input: unknown): PageReading {
    access(p, true);
    const i = parse(WriteReadingSchema, input);
    return this.database.write((sql) => {
      const page = readPage(sql, p, i.pageId, i.scopeId);
      version(page.version, i.expectedVersion);
      writable(page);
      if (
        (i.routineId ?? null) !== page.routineId ||
        (i.routineId && p.actorId !== p.ownerId && p.actorId !== i.routineId)
      )
        fail("FORBIDDEN", "Routine mismatch");
      if (!page.elements.some((e) => e.key === i.key && e.kind === "metric"))
        fail("INVALID_INPUT", "Reading needs a metric");
      const next: PageReading = {
        id: i.id,
        pageId: page.id,
        key: i.key,
        value: i.value,
        at: i.at,
        routineId: i.routineId ?? null,
      };
      const existing = sql.get<ReadingRow>("SELECT * FROM pd_readings WHERE id=?", i.id);
      if (existing) {
        if (JSON.stringify(reading(existing)) !== JSON.stringify(next)) fail("CONFLICT");
        return next;
      }
      sql.run(
        "INSERT INTO pd_readings VALUES(?,?,?,?,?,?)",
        next.id,
        page.id,
        next.key,
        next.value,
        next.at,
        next.routineId,
      );
      this.evaluate(sql, page, next);
      return next;
    });
  }
  private evaluate(sql: WriteSql, page: Page, next: PageReading): void {
    const watch = page.watch;
    if (!watch || watch.key !== next.key) return;
    const state = sql.get<{
      tripped: number;
      last_at: string | null;
      evaluated_at: string | null;
    }>("SELECT * FROM pd_alert_state WHERE page_id=?", page.id);
    if (state?.evaluated_at && Date.parse(next.at) < Date.parse(state.evaluated_at)) return;
    let tripped = next.value === watch.threshold;
    if (watch.operator === "gt") tripped = next.value > watch.threshold;
    else if (watch.operator === "lt") tripped = next.value < watch.threshold;
    const notify =
      tripped &&
      !state?.tripped &&
      (!state?.last_at ||
        Date.parse(next.at) - Date.parse(state.last_at) >= watch.cooldownSeconds * 1000);
    if (notify)
      sql.run(
        "INSERT INTO pd_alerts(page_id,reading_id,at) VALUES(?,?,?)",
        page.id,
        next.id,
        next.at,
      );
    sql.run(
      "INSERT INTO pd_alert_state VALUES(?,?,?,?) ON CONFLICT(page_id) DO UPDATE SET tripped=excluded.tripped,last_at=excluded.last_at,evaluated_at=excluded.evaluated_at",
      page.id,
      +tripped,
      notify ? next.at : (state?.last_at ?? null),
      next.at,
    );
  }
  readings(p: DomainPrincipal, input: unknown): PageReading[] {
    access(p);
    const i = parse(ListPageReadingsSchema, input);
    return this.database.read((sql) => {
      readPage(sql, p, i.id, i.scopeId);
      const cursor = i.afterReadingId
        ? sql.get<{ id: string; at: string }>(
            "SELECT id,at FROM pd_readings WHERE page_id=? AND id=?",
            i.id,
            i.afterReadingId,
          )
        : undefined;
      if (i.afterReadingId && !cursor) fail("INVALID_INPUT", "Cursor does not belong to this page");
      const limit = Math.min(i.limit ?? 100, 500);
      // Separate equal-time and later-time seeks so SQLite can use both index keys.
      const rows = cursor
        ? sql.all<ReadingRow>(
            `SELECT * FROM pd_readings WHERE page_id=?
             AND julianday(at)=julianday(?) AND id>?
             ORDER BY id LIMIT ?`,
            i.id,
            cursor.at,
            cursor.id,
            limit,
          )
        : [];
      if (rows.length < limit)
        rows.push(
          ...sql.all<ReadingRow>(
            `SELECT * FROM pd_readings WHERE page_id=?
           ${cursor ? "AND julianday(at)>julianday(?)" : ""}
           ORDER BY julianday(at),id LIMIT ?`,
            i.id,
            ...(cursor ? [cursor.at] : []),
            limit - rows.length,
          ),
        );
      return rows.map(reading);
    });
  }
  alerts(p: DomainPrincipal, input: unknown) {
    access(p);
    const i = parse(PageIdentitySchema, input);
    return this.database.read((sql) => {
      readPage(sql, p, i.id, i.scopeId);
      return sql
        .all<{
          sequence: number;
          page_id: string;
          reading_id: string;
          at: string;
        }>("SELECT * FROM pd_alerts WHERE page_id=? ORDER BY sequence", i.id)
        .map((r) =>
          PageAlertSchema.parse({
            sequence: r.sequence,
            pageId: r.page_id,
            readingId: r.reading_id,
            at: r.at,
            kind: "page.alert",
          }),
        );
    });
  }
  remove(p: DomainPrincipal, input: unknown) {
    access(p, true);
    ownerOnly(p);
    const i = parse(PageMutationSchema, input);
    return this.database.write((sql) => {
      const old = readPage(sql, p, i.id, i.scopeId);
      version(old.version, i.expectedVersion);
      removeRow(sql, "pd_pages", old.id, old.version);
      return { id: old.id, version: old.version + 1, removed: true };
    });
  }
}
