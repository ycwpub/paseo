import { z } from "zod";
import {
  DomainId,
  PageSchema,
  RoutineRunSchema,
  RoutineRunResultSchema,
  PageWatchStateSchema,
  type DomainPrincipal,
  type Page,
  type RoutineRunResult,
  type PageWatchState,
} from "../../../../protocol/src/personal-domains.js";
import { DomainService, access, parse, fail } from "./core.js";
import type { PageService } from "./pages.js";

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
function trips(watch: NonNullable<Page["watch"]>, value: number): boolean {
  if (watch.operator === "gt") return value > watch.threshold;
  if (watch.operator === "lt") return value < watch.threshold;
  return value === watch.threshold;
}

/**
 * Page watch/routine/alert executor (gap 10, D09). A parent scheduler supplies the clock and calls these
 * deterministic steps with an explicit time; no timers or delivery transport are created here. Routine runs
 * write one reading from the page's current watch metric and evaluate the watch; the alert dedup/cooldown
 * state is the same `pd_alert_state` the CRUD layer maintains, so a duplicate run inside the cooldown does
 * not re-arm a newer alert.
 */
export class PageExecutor extends DomainService {
  constructor(
    database: import("../database/index.js").DaemonDatabase,
    options: import("./core.js").DomainOptions = {},
    private readonly pages: PageService,
  ) {
    super(database, options);
  }

  runRoutine(p: DomainPrincipal, input: unknown): RoutineRunResult {
    access(p, true);
    const i = parse(RoutineRunSchema, input);
    const page = this.database.read((sql) => {
      const row = sql.get<PageRow>(
        "SELECT * FROM pd_pages WHERE owner_id=? AND routine_id=?",
        p.ownerId,
        i.routineId,
      );
      return row ? decode(row) : undefined;
    });
    if (!page) fail("NOT_FOUND", "No page bound to this routine");
    if (page.status !== "kept") fail("NOT_KEPT");
    if (page.paused) fail("PAUSED");
    const watch = page.watch;
    if (!watch) fail("INVALID_INPUT", "Routine page needs a watch");
    const metric = page.elements.find((e) => e.key === watch.key && e.kind === "metric");
    if (!metric) fail("INVALID_INPUT", "Watch needs a metric element");
    const at = i.at ?? this.now();
    this.pages.writeReading(p, {
      id: i.readingId,
      pageId: page.id,
      scopeId: page.scopeId,
      expectedVersion: page.version,
      key: watch.key,
      value: metric.value,
      at,
      routineId: i.routineId,
    });
    const alerts = this.pages
      .alerts(p, { id: page.id, scopeId: page.scopeId })
      .filter((a) => a.readingId === i.readingId);
    return RoutineRunResultSchema.parse({
      routineId: i.routineId,
      pageId: page.id,
      readingId: i.readingId,
      at,
      alerts,
    });
  }

  watch(p: DomainPrincipal, input: unknown): PageWatchState[] {
    access(p);
    const i = parse(z.strictObject({ scopeId: DomainId }), input);
    return this.database.read((sql) =>
      sql
        .all<PageRow>(
          "SELECT * FROM pd_pages WHERE owner_id=? AND scope_id=? ORDER BY id",
          p.ownerId,
          i.scopeId,
        )
        .map(decode)
        .filter((page) => page.status === "kept" && !page.paused && page.watch)
        .map((page) => {
          const watch = page.watch!;
          const reading = sql.get<{ value: number }>(
            "SELECT value FROM pd_readings WHERE page_id=? AND key=? ORDER BY julianday(at),id DESC LIMIT 1",
            page.id,
            watch.key,
          );
          const state = sql.get<{ tripped: number; last_at: string | null }>(
            "SELECT tripped,last_at FROM pd_alert_state WHERE page_id=?",
            page.id,
          );
          const value = reading?.value ?? null;
          return PageWatchStateSchema.parse({
            pageId: page.id,
            title: page.title,
            key: watch.key,
            operator: watch.operator,
            threshold: watch.threshold,
            value,
            tripped: value !== null ? trips(watch, value) : !!state?.tripped,
            lastAlertAt: state?.last_at ?? null,
          });
        }),
    );
  }
}
