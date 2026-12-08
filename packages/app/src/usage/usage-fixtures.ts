import type {
  BudgetAlert,
  MonthlyBudgetView,
  UsageReport,
  UsageTotals,
} from "@getpaseo/protocol/usage/usage-messages";

export function usageTotals(inputTokens = 12): UsageTotals {
  return {
    calls: 1,
    acceptedCalls: 1,
    statuses: { started: 0, completed: 1, failed: 0, canceled: 0, rejected: 0 },
    inputTokens,
    outputTokens: 3,
    cachedInputTokens: 2,
    cachedWriteTokens: 0,
    totalCostUsd: 0.3,
    billedCostUsd: 0.1,
    providerEstimatedCostUsd: 0.2,
    unknownPricingCostUsd: 0,
    unclassifiedCostUsd: 0,
    coverage: {
      missingUsageRows: 0,
      unpricedRows: 0,
      missingModelRows: 0,
      missingSessionRows: 0,
      inputTokensRows: 1,
      outputTokensRows: 1,
      cachedInputTokensRows: 1,
      cachedWriteTokensRows: 0,
      pricedRows: 1,
      nativeRows: 1,
      partialKnownRows: 1,
      mainLoopRows: 1,
      unknownPrefixRows: 1,
      scopeUnknownRows: 1,
      auxiliaryRows: 0,
      unknownPricingRows: 0,
      unknownCurrencyRows: 0,
      billedRows: 1,
      providerEstimatedRows: 1,
      unclassifiedPriceRows: 0,
      contextWindowTokensIncluded: false,
      contextExcludedRows: 0,
      contextExclusionEvidence: "not-recorded",
      nativeSources: [{ source: "native-test", observations: 1 }],
      provenance: [
        {
          source: "native-test",
          field: "inputTokens",
          basis: "unknown",
          coverage: "main-loop",
          pricingKind: null,
          pricingSource: null,
          currency: null,
          observations: 1,
          observed: 1,
          prefixUnknown: 1,
        },
      ],
    },
  };
}

export function usageReport(label = "session-a", inputTokens = 12): UsageReport {
  const totals = usageTotals(inputTokens);
  return {
    source: "invocation-ledger-attempts",
    from: 0,
    to: Date.now(),
    totals,
    days: [{ day: "2026-12-02", totals }],
    groups: { provider: [{ value: "codex", totals }] },
    sessions: [{ value: label, totals }],
    retention: {
      rowLimit: 5000,
      retainedRows: 1,
      retainedFrom: 0,
      evictedRows: null,
      historicalCoverageComplete: false,
    },
  };
}

export function budgetView(): MonthlyBudgetView {
  return {
    config: { amountUsd: 10, thresholds: [80, 100] },
    period: "2026-12",
    actualCostUsd: 0.3,
    monthlyAggregates: [],
    coverage: {
      trackingStartedAt: 0,
      retainedFrom: 0,
      historicalCoverageComplete: false,
      pricedRows: 1,
      unpricedRows: 0,
      unknownRows: 0,
      costCoverageComplete: true,
    },
  };
}

export function budgetAlert(id = "00000000-0000-4000-8000-000000000001"): BudgetAlert {
  return {
    id,
    period: "2026-12",
    threshold: 80,
    amountUsd: 10,
    actualCostUsd: 8,
    createdAt: Date.now(),
    status: "pending",
  };
}
