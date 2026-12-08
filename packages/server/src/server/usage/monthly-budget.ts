import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  MonthlyBudgetSchema,
  MonthlyPeriodSchema,
  type MonthlyBudget,
  type BudgetAlert,
  type MonthlyBudgetView,
} from "@getpaseo/protocol/usage/usage-messages";
export {
  MonthlyBudgetSchema,
  MonthlyPeriodSchema,
  BudgetAlertSchema,
  type MonthlyBudget,
  type BudgetAlert,
  type MonthlyBudgetView,
} from "@getpaseo/protocol/usage/usage-messages";
import type { InvocationLedgerSnapshot, InvocationRow } from "./invocation-ledger.js";
import {
  COST_DECIMAL_EXPONENT,
  ExactCostSchema,
  costUnits,
  decimalParts,
  exactCost,
  projectCost,
  type DecimalParts,
} from "./decimal-cost.js";

export const MONTHLY_AGGREGATE_LIMIT = 24;
export const BUDGET_ALERT_LIMIT = 384;
export const BUDGET_THRESHOLD_HISTORY_LIMIT = 512;
export const BUDGET_ALERT_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const epoch = z.number().int().min(0).max(8_640_000_000_000_000);
export class BudgetThresholdHistoryLimitError extends Error {
  constructor(readonly period: string) {
    super(
      `Budget threshold history limit (${BUDGET_THRESHOLD_HISTORY_LIMIT}) reached for ${period}`,
    );
    this.name = "BudgetThresholdHistoryLimitError";
  }
}
const contributionCoverageSchema = z.enum(["priced", "unpriced", "unknown", "excluded"]);
type ContributionCoverage = z.infer<typeof contributionCoverageSchema>;
const costCoverageSchema = z.object({
  pricedRows: z.number().int().nonnegative(),
  unpricedRows: z.number().int().nonnegative(),
  unknownRows: z.number().int().nonnegative(),
  // False means historical counts are unknown; priced/unpriced/unknown rows cover known contributions.
  complete: z.boolean(),
});
type CostCoverage = z.infer<typeof costCoverageSchema>;
export const AccountedContributionSchema = z.object({
  period: MonthlyPeriodSchema,
  totalCostUsd: z.number().nonnegative(),
  totalCostUsdExact: ExactCostSchema.optional(),
  costCoverage: contributionCoverageSchema.optional(),
});
export const MonthlyAggregateSchema = z.object({
  period: MonthlyPeriodSchema,
  actualCostUsd: z.number().nonnegative(),
  actualCostUsdExact: ExactCostSchema.optional(),
  historicalCoverageComplete: z.boolean(),
  costCoverage: costCoverageSchema.optional(),
  crossedThresholds: z.array(z.number().positive()).optional(),
  // Absent: unknown legacy policy. Null: explicitly unconfigured/cleared.
  // One last-applicable policy per retained month, not a configuration history.
  budgetPolicy: MonthlyBudgetSchema.nullable().optional(),
});
export type MonthlyAggregate = z.infer<typeof MonthlyAggregateSchema>;
export const CostTrackingSchema = z.object({
  startedAt: epoch,
  retainedFrom: epoch.nullable(),
  completeSince: epoch,
  latestPeriod: MonthlyPeriodSchema,
});

export function utcMonth(timestamp: number): string {
  const iso = new Date(epoch.parse(timestamp)).toISOString();
  return MonthlyPeriodSchema.parse(iso.slice(0, 7));
}
function monthStart(period: string): number {
  return Date.parse(`${period}-01T00:00:00.000Z`);
}
function oldestPeriod(latest: string): string {
  const date = new Date(monthStart(latest));
  date.setUTCMonth(date.getUTCMonth() - MONTHLY_AGGREGATE_LIMIT + 1);
  // Epoch-zero ledgers have no earlier supported periods.
  return utcMonth(Math.max(0, date.getTime()));
}
function aggregate(state: InvocationLedgerSnapshot, period: string): MonthlyAggregate | undefined {
  const tracking = state.costTracking!;
  if (period < oldestPeriod(tracking.latestPeriod)) return undefined;
  const months = state.monthlyAggregates!;
  let month = months.find((entry) => entry.period === period);
  if (!month) {
    const complete = monthStart(period) >= tracking.completeSince;
    month = {
      period,
      actualCostUsd: 0,
      actualCostUsdExact: { coefficient: "0", exponent: COST_DECIMAL_EXPONENT },
      crossedThresholds: [],
      historicalCoverageComplete: complete,
      costCoverage: emptyCostCoverage(complete),
    };
    months.push(month);
    months.sort((a, b) => (a.period < b.period ? -1 : 1));
  }
  return month;
}
function emptyCostCoverage(complete: boolean): CostCoverage {
  return { pricedRows: 0, unpricedRows: 0, unknownRows: 0, complete };
}
function contributionCoverage(row: InvocationRow): ContributionCoverage {
  if (row.status === "rejected") return "excluded";
  // Known priced contributions stay priced even when another native segment has a gap.
  if (row.usage?.totalCostUsd !== undefined) return "priced";
  if (row.nativeAccounting?.unknownCoverage) return "unknown";
  if (!row.usage) return "unknown";
  return row.usage.totalCostUsd === undefined ? "unpriced" : "priced";
}
function adjustCostCoverage(
  coverage: CostCoverage,
  contribution: ContributionCoverage,
  delta: number,
): void {
  if (contribution !== "excluded") coverage[`${contribution}Rows`] += delta;
}

/** Missing metadata cannot recover evicted coverage. Rebuild retained counts, not accrued costs. */
function prepareCostCoverage(state: InvocationLedgerSnapshot): void {
  const incomplete = new Set<string>();
  for (const month of state.monthlyAggregates!)
    if (!month.costCoverage) incomplete.add(month.period);
  for (const row of state.rows)
    if (row.accountedContribution?.costCoverage === undefined)
      incomplete.add(utcMonth(row.startedAt));
  if (incomplete.size === 0) return;
  for (const period of incomplete) {
    const month = aggregate(state, period);
    if (month) month.costCoverage = emptyCostCoverage(false);
  }
  for (const row of state.rows) {
    const period = utcMonth(row.startedAt);
    if (!incomplete.has(period)) continue;
    const coverage = contributionCoverage(row);
    const amount = row.status === "rejected" ? 0 : (row.usage?.totalCostUsd ?? 0);
    // Existing totals may include this row even if its contribution metadata was absent.
    const previous = row.accountedContribution?.totalCostUsd ?? amount;
    row.accountedContribution = {
      period,
      totalCostUsd: previous,
      totalCostUsdExact: row.accountedContribution?.totalCostUsdExact,
      costCoverage: coverage,
    };
    const month = aggregate(state, period);
    if (month) adjustCostCoverage(month.costCoverage!, coverage, 1);
  }
}

/** Must run inside the ledger transaction, before eviction or usage mutation. */
export function prepareMonthlyAccounting(state: InvocationLedgerSnapshot, now: number): void {
  const period = utcMonth(now);
  if (!state.costTracking) {
    const retainedFrom = state.rows.reduce<number | null>(
      (start, row) => (start === null ? row.startedAt : Math.min(start, row.startedAt)),
      null,
    );
    const nextMonth = new Date(monthStart(period));
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const legacy = state.retention === undefined;
    state.costTracking = {
      startedAt: now,
      retainedFrom,
      completeSince: legacy ? nextMonth.getTime() : now,
      latestPeriod: period,
    };
    state.monthlyAggregates = [];
    for (const row of state.rows) {
      delete row.accountedContribution;
      accountInvocationCost(state, row);
    }
  }
  const tracking = state.costTracking;
  if (period > tracking.latestPeriod) tracking.latestPeriod = period;
  const oldest = oldestPeriod(tracking.latestPeriod);
  state.monthlyAggregates = state.monthlyAggregates!.filter((entry) => entry.period >= oldest);
  for (const entry of state.monthlyAggregates) prepareExactCost(entry);
  const month = aggregate(state, period);
  // Only the current policy is knowable. Never backfill historical legacy months
  // or apply a newer policy to a past period after a clock rollback.
  if (month && period === tracking.latestPeriod && month.budgetPolicy === undefined)
    month.budgetPolicy = state.monthlyBudget ?? null;
  prepareCostCoverage(state);
  pruneBudgetAlerts(state, now);
}

/** U1 receives normalized invocation snapshots. A correction replaces the previous contribution. */
export function accountInvocationCost(state: InvocationLedgerSnapshot, row: InvocationRow): void {
  const period = utcMonth(row.startedAt);
  const amount = row.status === "rejected" ? 0 : (row.usage?.totalCostUsd ?? 0);
  const previous = row.accountedContribution?.totalCostUsd ?? 0;
  const amountExact =
    row.status === "rejected"
      ? exactCost(0n)
      : (row.nativeAccounting?.totalCostUsdExact ?? exactCost(costUnits(amount)));
  const previousExact =
    row.accountedContribution?.totalCostUsdExact ?? exactCost(costUnits(previous));
  const coverage = contributionCoverage(row);
  const previousCoverage = row.accountedContribution?.costCoverage;
  const month = aggregate(state, period);
  if (month) {
    const cost =
      prepareExactCost(month) + BigInt(amountExact.coefficient) - BigInt(previousExact.coefficient);
    // Legacy totals can be smaller than their retained contributions.
    setExactCost(month, cost < 0n ? 0n : cost);
    if (previousCoverage !== coverage) {
      if (previousCoverage !== undefined)
        adjustCostCoverage(month.costCoverage!, previousCoverage, -1);
      adjustCostCoverage(month.costCoverage!, coverage, 1);
    }
    if (row.nativeAccounting?.unknownCoverage) month.costCoverage!.complete = false;
  }
  row.accountedContribution = {
    period,
    totalCostUsd: amount,
    costCoverage: coverage,
    ...(row.nativeAccounting?.totalCostUsdExact ? { totalCostUsdExact: amountExact } : {}),
  };
}

export function monthlyBudgetView(state: InvocationLedgerSnapshot, now: number): MonthlyBudgetView {
  const period = utcMonth(now);
  const month = state.monthlyAggregates!.find((entry) => entry.period === period);
  const tracking = state.costTracking!;
  return {
    config: state.monthlyBudget ?? null,
    period,
    actualCostUsd: month?.actualCostUsd ?? 0,
    monthlyAggregates: state.monthlyAggregates!,
    coverage: {
      trackingStartedAt: tracking.startedAt,
      retainedFrom: tracking.retainedFrom,
      historicalCoverageComplete: month?.historicalCoverageComplete ?? false,
      pricedRows: month?.costCoverage?.pricedRows ?? 0,
      unpricedRows: month?.costCoverage?.unpricedRows ?? 0,
      unknownRows: month?.costCoverage?.unknownRows ?? 0,
      costCoverageComplete: month?.costCoverage?.complete ?? false,
    },
  };
}

function setExactCost(month: MonthlyAggregate, units: bigint): void {
  const exact = exactCost(units);
  month.actualCostUsdExact = exact;
  // The public number cannot represent an overflowing sum. Saturate only this
  // projection; persisted exact costs still drive corrections and thresholds.
  month.actualCostUsd = projectCost(exact);
}
function prepareExactCost(month: MonthlyAggregate): bigint {
  if (!month.actualCostUsdExact) {
    // Evicted contributions and previous binary drift cannot be reconstructed.
    // Seed once from the accrued total, never add retained rows on top of it.
    month.historicalCoverageComplete = false;
    setExactCost(month, costUnits(month.actualCostUsd));
  }
  return BigInt(month.actualCostUsdExact!.coefficient);
}
function thresholdReached(cost: DecimalParts, budget: MonthlyBudget, threshold: number): boolean {
  if (cost.coefficient === 0n) return false;
  // Use the exact aggregate, never its potentially lossy numeric projection.
  const amount = decimalParts(budget.amountUsd);
  const percent = decimalParts(threshold);
  const leftExponent = cost.exponent + 2;
  const rightExponent = amount.exponent + percent.exponent;
  const commonExponent = Math.min(leftExponent, rightExponent);
  return (
    cost.coefficient * 10n ** BigInt(leftExponent - commonExponent) >=
    amount.coefficient * percent.coefficient * 10n ** BigInt(rightExponent - commonExponent)
  );
}

/** History expiry never erases the period's threshold tombstones. No delivery happens here. */
export function recordBudgetAlerts(state: InvocationLedgerSnapshot, now: number): void {
  state.budgetAlerts ??= [];
  // At most 24 months, each with at most 16 policy thresholds. Late costs belong
  // to the start month and must use its policy, not the completion month's.
  for (const month of state.monthlyAggregates!) {
    const budget = month.budgetPolicy;
    if (!budget) continue;
    month.crossedThresholds ??= [];
    for (const threshold of budget.thresholds) {
      if (month.crossedThresholds.includes(threshold)) continue;
      if (
        !thresholdReached(
          { coefficient: prepareExactCost(month), exponent: COST_DECIMAL_EXPONENT },
          budget,
          threshold,
        )
      )
        continue;
      month.crossedThresholds.push(threshold);
      state.budgetAlerts.push({
        id: randomUUID(),
        period: month.period,
        threshold,
        amountUsd: budget.amountUsd,
        actualCostUsd: month.actualCostUsd,
        createdAt: now,
        status: "pending",
      });
    }
  }
  pruneBudgetAlerts(state, now);
}
function pruneBudgetAlerts(state: InvocationLedgerSnapshot, now: number): void {
  state.budgetAlerts = (state.budgetAlerts ?? [])
    .filter((alert) => alert.createdAt > now - BUDGET_ALERT_TTL_MS)
    .slice(-BUDGET_ALERT_LIMIT);
}

/** Persist unknown BEFORE calling the notification adapter. Unknown is never claimable again. */
export function claimBudgetAlert(
  state: InvocationLedgerSnapshot,
  id: string,
  now: number,
): BudgetAlert | null {
  const alert = state.budgetAlerts!.find((entry) => entry.id === id);
  if (!alert || alert.status !== "pending") return null;
  alert.status = "unknown";
  alert.claimedAt = now;
  return { ...alert };
}
export function markBudgetAlert(
  state: InvocationLedgerSnapshot,
  id: string,
  status: "presented" | "unknown",
  now: number,
): void {
  const alert = state.budgetAlerts!.find((entry) => entry.id === id);
  if (!alert) throw new Error("Unknown budget alert");
  if (alert.status === "presented") return;
  if (status === "presented" && alert.status === "pending")
    throw new Error("Budget alert must be claimed before presentation");
  alert.status = status;
  if (status === "presented") alert.presentedAt = now;
  else alert.claimedAt ??= now;
}
