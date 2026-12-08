import {
  UsageDimensionSchema,
  UsageQuerySchema,
  INVOCATION_ROW_LIMIT,
  type UsageDimension,
  type UsageGroup,
  type UsageQuery,
  type UsageReport,
} from "@getpaseo/protocol/usage/usage-messages";
import type { InvocationLedgerSnapshot, InvocationRow } from "./invocation-ledger.js";
import { UsageAccumulator } from "./usage-report-totals.js";

export {
  UsageQuerySchema,
  INVOCATION_ROW_LIMIT,
  type UsageDimension,
  type UsageQuery,
  type UsageGroup,
  type UsageReport,
  type UsageTotals,
} from "@getpaseo/protocol/usage/usage-messages";

function group(rows: InvocationRow[], dimension: UsageDimension): UsageGroup[] {
  const groups = new Map<string | null, UsageAccumulator>();
  for (const row of rows) {
    const value = row[dimension] ?? null;
    const total = groups.get(value) ?? new UsageAccumulator();
    total.add(row);
    groups.set(value, total);
  }
  return Array.from(groups, ([value, total]) => ({ value, totals: total.finish() })).sort((a, b) =>
    compareValues(a.value, b.value),
  );
}
function compareValues(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a < b ? -1 : 1;
}

/** UTC buckets use invocation start time. Known native prices include labeled provider estimates. */
export function analyzeUsage(state: InvocationLedgerSnapshot, value: UsageQuery): UsageReport {
  const query = UsageQuerySchema.parse(value);
  const rows = state.rows.filter((row) => {
    if (row.startedAt < query.from || row.startedAt >= query.to) return false;
    return UsageDimensionSchema.options.every(
      (key) => query[key] === undefined || query[key] === row[key],
    );
  });
  const total = new UsageAccumulator();
  const days = new Map<string, UsageAccumulator>();
  for (const row of rows) {
    total.add(row);
    const day = new Date(row.startedAt).toISOString().split("T")[0]!;
    const daily = days.get(day) ?? new UsageAccumulator();
    daily.add(row);
    days.set(day, daily);
  }
  const groups: UsageReport["groups"] = {};
  for (const dimension of query.groupBy) groups[dimension] = group(rows, dimension);
  const sessions = group(
    rows.filter((row) => row.sessionId !== undefined),
    "sessionId",
  );
  sessions.sort(
    (a, b) => b.totals[query.rankBy] - a.totals[query.rankBy] || compareValues(a.value, b.value),
  );
  return {
    source: "invocation-ledger-attempts",
    from: query.from,
    to: query.to,
    totals: total.finish(),
    days: Array.from(days, ([day, daily]) => ({ day, totals: daily.finish() })).sort((a, b) =>
      compareValues(a.day, b.day),
    ),
    groups,
    sessions: sessions.slice(0, query.rankLimit),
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
