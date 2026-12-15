import {
  UsageScopeQuerySchema,
  type UsageScopeQuery,
  type UsageScopeReport,
  type UsageScopeTotals,
} from "@getpaseo/protocol/usage/usage-scope-messages";
import type { InvocationLedgerSnapshot, InvocationRow } from "./invocation-ledger.js";
import { UsageAccumulator } from "./usage-report-totals.js";
import { INVOCATION_ROW_LIMIT } from "./usage-analytics.js";

type Scope = UsageScopeReport["scope"];
type Subject = UsageScopeReport["objects"]["tasks"][number];
function subject(row: InvocationRow, scope: Scope): Subject {
  if (scope === "project")
    return { id: row.projectId ?? null, name: row.projectName ?? null, taskType: null };
  if (scope === "bot") return { id: row.botId ?? null, name: row.botName ?? null, taskType: null };
  // Legacy agents can have been reused by business tasks, so missing task attribution stays unknown.
  return {
    id: row.taskType ? (row.taskId ?? null) : null,
    name: row.taskName ?? null,
    taskType: row.taskId ? (row.taskType ?? null) : null,
  };
}
function key(value: Subject) {
  return JSON.stringify([value.id, value.taskType]);
}
function subjects(rows: InvocationRow[], scope: Scope): Subject[] {
  const map = new Map<string, Subject>();
  for (const row of rows) {
    const value = subject(row, scope),
      previous = map.get(key(value));
    if (!previous || value.name) map.set(key(value), value);
  }
  return [...map.values()].sort((a, b) =>
    (a.name ?? a.id ?? "").localeCompare(b.name ?? b.id ?? ""),
  );
}
function nativeTotal(row: InvocationRow): number | null {
  const accounting = row.nativeAccounting;
  if (!accounting || accounting.unknownCoverage) return null;
  const entries = (accounting.auxiliaryObservations ?? []).filter((e) => e.field === "totalTokens");
  // Session totals and individual deltas do not prove a complete invocation total.
  if (entries.length !== 1) return null;
  const entry = entries[0]!;
  return entry.basis === "invocation-cumulative" && entry.coverage === "complete"
    ? entry.value
    : null;
}
function totals(rows: InvocationRow[]): UsageScopeTotals {
  const accumulator = new UsageAccumulator();
  let known = 0,
    value = 0;
  for (const row of rows) {
    accumulator.add(row);
    const native = nativeTotal(row);
    if (native !== null) {
      known++;
      value += native;
    }
  }
  return { ...accumulator.finish(), totalTokens: known ? value : null, totalTokensRows: known };
}
/** Independent dimensions share the one ledger; never add project, bot and task groups together. */
export function analyzeUsageScopes(
  state: InvocationLedgerSnapshot,
  input: UsageScopeQuery,
): UsageScopeReport {
  const query = UsageScopeQuerySchema.parse(input);
  const window = state.rows.filter((r) => r.startedAt >= query.from && r.startedAt < query.to);
  const rows = window.filter(
    (row) =>
      (query.projectId === undefined || query.projectId === (row.projectId ?? null)) &&
      (query.botId === undefined || query.botId === (row.botId ?? null)) &&
      (query.taskId === undefined ||
        (query.taskId === subject(row, "task").id &&
          (!query.taskType || query.taskType === row.taskType))) &&
      (!query.provider || query.provider === row.provider) &&
      (!query.model || query.model === row.model),
  );
  const grouped = new Map<string, { object: Subject; rows: InvocationRow[] }>();
  for (const row of rows) {
    const object = subject(row, query.scope);
    const group = grouped.get(key(object)) ?? { object, rows: [] };
    group.rows.push(row);
    if (object.name) group.object = object;
    grouped.set(key(object), group);
  }
  const groups = [...grouped.values()].map((g) => ({
    id: g.object.id,
    name: g.object.name,
    taskType: g.object.taskType,
    totals: totals(g.rows),
  }));
  groups.sort(
    (a, b) => b.totals[query.rankBy] - a.totals[query.rankBy] || key(a).localeCompare(key(b)),
  );
  return {
    source: "invocation-ledger-attempts",
    from: query.from,
    to: query.to,
    scope: query.scope,
    totals: totals(rows),
    groups,
    objects: {
      projects: subjects(window, "project"),
      bots: subjects(window, "bot"),
      tasks: subjects(window, "task"),
      providers: [...new Set(window.map((r) => r.provider))].sort(),
      models: [...new Set(window.flatMap((r) => (r.model ? [r.model] : [])))].sort(),
    },
    attribution: {
      projectUnknownRows: rows.filter((r) => !r.projectId).length,
      botUnknownRows: rows.filter((r) => !r.botId).length,
      taskUnknownRows: rows.filter((r) => !r.taskId || !r.taskType).length,
    },
    retention: {
      rowLimit: INVOCATION_ROW_LIMIT,
      retainedRows: state.rows.length,
      retainedFrom: state.rows.reduce<number | null>(
        (start, row) => (start === null ? row.startedAt : Math.min(start, row.startedAt)),
        null,
      ),
      evictedRows: state.retention?.evictedRows ?? null,
      historicalCoverageComplete: false,
    },
  };
}
