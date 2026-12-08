import type { UsageTotals, UsageProvenance } from "@getpaseo/protocol/usage/usage-messages";
import type { InvocationRow } from "./invocation-ledger.js";
import type {
  NativeAccountingObservation,
  NativeAuxiliaryObservation,
} from "./native-usage-sample.js";
import { costUnits, exactCost, projectCost } from "./decimal-cost.js";

const tokenFields = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cachedWriteTokens",
] as const;
const costFields = [
  "totalCostUsd",
  "billedCostUsd",
  "providerEstimatedCostUsd",
  "unknownPricingCostUsd",
  "unclassifiedCostUsd",
] as const;
type CostField = (typeof costFields)[number];

/** Query-local accumulator; all evidence is read from the ledger, never cached between queries. */
export class UsageAccumulator {
  private readonly costs = new Map<CostField, bigint>();
  private readonly tokens = new Map<(typeof tokenFields)[number], bigint>();
  private readonly sources = new Map<string, number>();
  private readonly provenance = new Map<string, UsageProvenance>();
  private readonly total: UsageTotals = {
    calls: 0,
    acceptedCalls: 0,
    statuses: { started: 0, completed: 0, failed: 0, canceled: 0, rejected: 0 },
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    cachedWriteTokens: 0,
    totalCostUsd: 0,
    billedCostUsd: 0,
    providerEstimatedCostUsd: 0,
    unknownPricingCostUsd: 0,
    unclassifiedCostUsd: 0,
    coverage: {
      missingUsageRows: 0,
      unpricedRows: 0,
      missingModelRows: 0,
      missingSessionRows: 0,
      inputTokensRows: 0,
      outputTokensRows: 0,
      cachedInputTokensRows: 0,
      cachedWriteTokensRows: 0,
      pricedRows: 0,
      nativeRows: 0,
      partialKnownRows: 0,
      mainLoopRows: 0,
      unknownPrefixRows: 0,
      scopeUnknownRows: 0,
      auxiliaryRows: 0,
      unknownPricingRows: 0,
      unknownCurrencyRows: 0,
      billedRows: 0,
      providerEstimatedRows: 0,
      unclassifiedPriceRows: 0,
      contextWindowTokensIncluded: false,
      contextExcludedRows: 0,
      contextExclusionEvidence: "not-recorded",
      nativeSources: [],
      provenance: [],
    },
  };

  add(row: InvocationRow): void {
    const total = this.total;
    const coverage = total.coverage;
    total.calls++;
    if (row.status !== "rejected") total.acceptedCalls++;
    total.statuses[row.status]++;
    if (!row.usage) coverage.missingUsageRows++;
    if (!row.model) coverage.missingModelRows++;
    if (!row.sessionId) coverage.missingSessionRows++;
    if (row.usage?.totalCostUsd === undefined) coverage.unpricedRows++;
    else {
      this.addCost(
        "totalCostUsd",
        row.nativeAccounting?.totalCostUsdExact
          ? BigInt(row.nativeAccounting.totalCostUsdExact.coefficient)
          : costUnits(row.usage.totalCostUsd),
      );
      coverage.pricedRows++;
    }
    for (const field of tokenFields) {
      const value = row.usage?.[field];
      if (value !== undefined) {
        this.tokens.set(field, (this.tokens.get(field) ?? 0n) + costUnits(value));
        coverage[`${field}Rows`]++;
      }
    }
    this.addNative(row);
  }

  private addNative(row: InvocationRow): void {
    const coverage = this.total.coverage;
    const accounting = row.nativeAccounting;
    if (!accounting) {
      if (row.usage?.totalCostUsd !== undefined) {
        this.addCost("unclassifiedCostUsd", costUnits(row.usage.totalCostUsd));
        coverage.unclassifiedPriceRows++;
      }
      return;
    }
    coverage.nativeRows++;
    if (accounting.contextExcluded) {
      coverage.contextExcludedRows++;
      coverage.contextExclusionEvidence = "recorded";
    }
    const entries = accounting.observations;
    const auxiliary = accounting.auxiliaryObservations ?? [];
    if (
      row.usage &&
      (accounting.unknownCoverage ||
        tokenFields.some((field) => row.usage?.[field] === undefined) ||
        row.usage.totalCostUsd === undefined)
    )
      coverage.partialKnownRows++;
    if (entries.some((entry) => entry.coverage === "main-loop")) coverage.mainLoopRows++;
    if (entries.some((entry) => entry.prefixUnknown)) coverage.unknownPrefixRows++;
    if (entries.some((entry) => entry.basis === "unknown")) coverage.scopeUnknownRows++;
    if (auxiliary.length) coverage.auxiliaryRows++;
    for (const entry of [...entries, ...auxiliary]) this.addEvidence(entry);
    this.addNativeCosts(row, entries);
  }

  private addNativeCosts(row: InvocationRow, entries: NativeAccountingObservation[]): void {
    const coverage = this.total.coverage;
    const kinds = new Set<CostField>();
    const costEntries = entries.filter((entry) => entry.field === "totalCostUsd");
    const prices = costEntries.flatMap((entry) => [
      entry.pricing,
      ...(entry.costSegments ?? []).map((segment) => segment.pricing),
    ]);
    for (const entry of costEntries) {
      for (const segment of entry.costSegments ?? []) {
        if (segment.pricing?.currency !== "USD") continue;
        let field: CostField = "providerEstimatedCostUsd";
        if (segment.pricing.pricingSource === "unknown") field = "unknownPricingCostUsd";
        else if (segment.pricing.kind === "billed") field = "billedCostUsd";
        kinds.add(field);
        this.addCost(field, BigInt(segment.contributionExact.coefficient));
      }
    }
    if (prices.some((pricing) => (pricing?.pricingSource ?? "unknown") === "unknown"))
      coverage.unknownPricingRows++;
    if (prices.some((pricing) => pricing?.currency !== "USD")) coverage.unknownCurrencyRows++;
    if (kinds.has("billedCostUsd")) coverage.billedRows++;
    if (kinds.has("providerEstimatedCostUsd")) coverage.providerEstimatedRows++;
    // Legacy normalized rows can lack segment evidence. Do not infer billed or estimated prices.
    if (
      row.usage?.totalCostUsd !== undefined &&
      !kinds.has("billedCostUsd") &&
      !kinds.has("providerEstimatedCostUsd")
    ) {
      this.addCost("unclassifiedCostUsd", costUnits(row.usage.totalCostUsd));
      coverage.unclassifiedPriceRows++;
    }
  }

  private addCost(field: CostField, units: bigint): void {
    this.costs.set(field, (this.costs.get(field) ?? 0n) + units);
  }
  private addEvidence(entry: NativeAccountingObservation | NativeAuxiliaryObservation): void {
    this.sources.set(entry.source, (this.sources.get(entry.source) ?? 0) + 1);
    const prices =
      "costSegments" in entry && entry.costSegments?.length
        ? entry.costSegments.map((segment) => segment.pricing)
        : ["pricing" in entry ? entry.pricing : undefined];
    for (const pricing of prices) {
      const evidence: UsageProvenance = {
        source: entry.source,
        field: entry.field,
        basis: entry.basis,
        coverage: entry.coverage,
        pricingKind: pricing?.kind ?? null,
        pricingSource: pricing?.pricingSource ?? null,
        currency: pricing?.currency ?? null,
        observations: 0,
        observed: 0,
        prefixUnknown: 0,
      };
      const key = JSON.stringify(evidence);
      const total = this.provenance.get(key) ?? evidence;
      total.observations++;
      if ("observed" in entry && entry.observed) total.observed++;
      if ("prefixUnknown" in entry && entry.prefixUnknown) total.prefixUnknown++;
      this.provenance.set(key, total);
    }
  }
  finish(): UsageTotals {
    for (const field of costFields)
      this.total[field] = projectCost(exactCost(this.costs.get(field) ?? 0n));
    for (const field of tokenFields)
      this.total[field] = projectCost(exactCost(this.tokens.get(field) ?? 0n));
    this.total.coverage.nativeSources = Array.from(this.sources, ([source, observations]) => ({
      source,
      observations,
    })).sort((a, b) => compareEvidence(a.source, b.source));
    this.total.coverage.provenance = Array.from(this.provenance)
      .sort(([a], [b]) => compareEvidence(a, b))
      .map(([, value]) => value);
    return this.total;
  }
}

function compareEvidence(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}
