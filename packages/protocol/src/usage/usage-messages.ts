import { z } from "zod";

export const INVOCATION_ROW_LIMIT = 5000;
export const UsageEpochSchema = z.number().int().min(0).max(8_640_000_000_000_000);
const identity = z.string().min(1).max(512);
const count = z.number().int().nonnegative();
const amount = z.number().finite().nonnegative();
export const UsageDimensionSchema = z.enum([
  "provider",
  "model",
  "botId",
  "userId",
  "workspaceId",
  "agentId",
  "sessionId",
]);
export type UsageDimension = z.infer<typeof UsageDimensionSchema>;
export const UsageQuerySchema = z
  .object({
    from: UsageEpochSchema,
    to: UsageEpochSchema,
    provider: identity.optional(),
    model: identity.optional(),
    botId: identity.optional(),
    userId: identity.optional(),
    workspaceId: identity.optional(),
    agentId: identity.optional(),
    sessionId: identity.optional(),
    groupBy: z.array(UsageDimensionSchema).max(7).default([]),
    rankLimit: z.number().int().min(1).max(100).default(10),
    rankBy: z
      .enum(["totalCostUsd", "inputTokens", "outputTokens", "calls"])
      .default("totalCostUsd"),
  })
  .strict()
  .refine((query) => query.from < query.to, { message: "from must precede to" })
  .refine((query) => new Set(query.groupBy).size === query.groupBy.length, {
    message: "groupBy dimensions must be distinct",
  });
export type UsageQuery = z.input<typeof UsageQuerySchema>;

export const UsageProvenanceSchema = z
  .object({
    source: identity,
    field: z.enum([
      "inputTokens",
      "cachedInputTokens",
      "cachedWriteTokens",
      "outputTokens",
      "totalCostUsd",
      "reasoningOutputTokens",
      "totalTokens",
    ]),
    basis: z.enum(["invocation-cumulative", "session-cumulative", "delta", "unknown"]),
    coverage: z.enum(["complete", "main-loop", "unknown"]),
    pricingKind: z.enum(["provider-estimate", "billed"]).nullable(),
    pricingSource: z.enum(["unknown", "list", "managed", "cache-rate", "contract"]).nullable(),
    currency: identity.nullable(),
    observations: count,
    observed: count,
    prefixUnknown: count,
  })
  .strict();
export type UsageProvenance = z.infer<typeof UsageProvenanceSchema>;
export const UsageTotalsSchema = z
  .object({
    calls: count,
    acceptedCalls: count,
    statuses: z
      .object({
        started: count,
        completed: count,
        failed: count,
        canceled: count,
        rejected: count,
      })
      .strict(),
    inputTokens: amount,
    outputTokens: amount,
    cachedInputTokens: amount,
    cachedWriteTokens: amount,
    totalCostUsd: amount,
    billedCostUsd: amount,
    providerEstimatedCostUsd: amount,
    unknownPricingCostUsd: amount,
    unclassifiedCostUsd: amount,
    coverage: z
      .object({
        missingUsageRows: count,
        unpricedRows: count,
        missingModelRows: count,
        missingSessionRows: count,
        inputTokensRows: count,
        outputTokensRows: count,
        cachedInputTokensRows: count,
        cachedWriteTokensRows: count,
        pricedRows: count,
        nativeRows: count,
        partialKnownRows: count,
        mainLoopRows: count,
        unknownPrefixRows: count,
        scopeUnknownRows: count,
        auxiliaryRows: count,
        unknownPricingRows: count,
        unknownCurrencyRows: count,
        billedRows: count,
        providerEstimatedRows: count,
        unclassifiedPriceRows: count,
        contextWindowTokensIncluded: z.literal(false),
        contextExcludedRows: count,
        contextExclusionEvidence: z.enum(["recorded", "not-recorded"]),
        nativeSources: z
          .array(z.object({ source: identity, observations: count }).strict())
          .max(640000),
        // 5000 rows x (64 observations x 16 price segments + 64 auxiliary observations).
        provenance: z.array(UsageProvenanceSchema).max(5_440_000),
      })
      .strict(),
  })
  .strict();
export type UsageTotals = z.infer<typeof UsageTotalsSchema>;
export const UsageGroupSchema = z
  .object({
    value: identity.nullable(),
    totals: UsageTotalsSchema,
  })
  .strict();
export type UsageGroup = z.infer<typeof UsageGroupSchema>;
const groups = z.array(UsageGroupSchema).max(INVOCATION_ROW_LIMIT);
export const UsageReportSchema = z
  .object({
    source: z.literal("invocation-ledger-attempts"),
    from: UsageEpochSchema,
    to: UsageEpochSchema,
    totals: UsageTotalsSchema,
    days: z
      .array(
        z
          .object({
            day: z.string().regex(/^(?:\d{4}|[+-]\d{6})-\d{2}-\d{2}$/),
            totals: UsageTotalsSchema,
          })
          .strict(),
      )
      .max(INVOCATION_ROW_LIMIT),
    groups: z
      .object({
        provider: groups.optional(),
        model: groups.optional(),
        botId: groups.optional(),
        userId: groups.optional(),
        workspaceId: groups.optional(),
        agentId: groups.optional(),
        sessionId: groups.optional(),
      })
      .strict(),
    sessions: z.array(UsageGroupSchema).max(100),
    retention: z
      .object({
        rowLimit: z.literal(INVOCATION_ROW_LIMIT),
        retainedRows: count.max(INVOCATION_ROW_LIMIT),
        retainedFrom: UsageEpochSchema.nullable(),
        evictedRows: count.nullable(),
        historicalCoverageComplete: z.literal(false),
      })
      .strict(),
  })
  .strict();
export type UsageReport = z.infer<typeof UsageReportSchema>;

export const MonthlyPeriodSchema = z
  .string()
  .regex(/^\d{4}-\d{2}$/)
  .refine((period) => Number(period.slice(5)) >= 1 && Number(period.slice(5)) <= 12);
export const MonthlyBudgetSchema = z
  .object({
    amountUsd: z.number().finite().positive(),
    thresholds: z.array(z.number().finite().positive()).max(16),
  })
  .strict()
  .refine((value) => new Set(value.thresholds).size === value.thresholds.length, {
    message: "Budget thresholds must be distinct",
  });
export type MonthlyBudget = z.infer<typeof MonthlyBudgetSchema>;
export const BudgetAlertSchema = z
  .object({
    id: z.string().uuid(),
    period: MonthlyPeriodSchema,
    threshold: z.number().finite().positive(),
    amountUsd: z.number().finite().positive(),
    actualCostUsd: amount,
    createdAt: UsageEpochSchema,
    status: z.enum(["pending", "presented", "unknown"]),
    claimedAt: UsageEpochSchema.optional(),
    presentedAt: UsageEpochSchema.optional(),
  })
  .strict();
export type BudgetAlert = z.infer<typeof BudgetAlertSchema>;
export const MonthlyBudgetViewSchema = z
  .object({
    config: MonthlyBudgetSchema.nullable(),
    period: MonthlyPeriodSchema,
    actualCostUsd: amount,
    monthlyAggregates: z
      .array(
        z
          .object({
            period: MonthlyPeriodSchema,
            actualCostUsd: amount,
            historicalCoverageComplete: z.boolean(),
            costCoverage: z
              .object({
                pricedRows: count,
                unpricedRows: count,
                unknownRows: count,
                complete: z.boolean(),
              })
              .strict()
              .optional(),
            crossedThresholds: z.array(z.number().finite().positive()).max(512).optional(),
            budgetPolicy: MonthlyBudgetSchema.nullable().optional(),
          })
          .strict(),
      )
      .max(24),
    coverage: z
      .object({
        trackingStartedAt: UsageEpochSchema,
        retainedFrom: UsageEpochSchema.nullable(),
        historicalCoverageComplete: z.boolean(),
        pricedRows: count,
        unpricedRows: count,
        unknownRows: count,
        costCoverageComplete: z.boolean(),
      })
      .strict(),
  })
  .strict();
export type MonthlyBudgetView = z.infer<typeof MonthlyBudgetViewSchema>;

const requestId = identity;
const alertId = z.string().uuid();
export const UsageQueryRequestSchema = z
  .object({
    type: z.literal("usage.analytics.query.request"),
    requestId,
    query: UsageQuerySchema,
  })
  .strict();
export const UsageQueryResponseSchema = z
  .object({
    type: z.literal("usage.analytics.query.response"),
    payload: z.object({ requestId, report: UsageReportSchema }).strict(),
  })
  .strict();
export const UsageBudgetGetRequestSchema = z
  .object({
    type: z.literal("usage.budget.get.request"),
    requestId,
  })
  .strict();
export const UsageBudgetGetResponseSchema = z
  .object({
    type: z.literal("usage.budget.get.response"),
    payload: z.object({ requestId, budget: MonthlyBudgetViewSchema }).strict(),
  })
  .strict();
export const UsageBudgetSetRequestSchema = z
  .object({
    type: z.literal("usage.budget.set.request"),
    requestId,
    budget: MonthlyBudgetSchema,
  })
  .strict();
export const UsageBudgetSetResponseSchema = z
  .object({
    type: z.literal("usage.budget.set.response"),
    payload: z.object({ requestId, budget: MonthlyBudgetViewSchema }).strict(),
  })
  .strict();
export const UsageBudgetClearRequestSchema = z
  .object({
    type: z.literal("usage.budget.clear.request"),
    requestId,
  })
  .strict();
export const UsageBudgetClearResponseSchema = z
  .object({
    type: z.literal("usage.budget.clear.response"),
    payload: z.object({ requestId, budget: MonthlyBudgetViewSchema }).strict(),
  })
  .strict();
export const UsageAlertsListRequestSchema = z
  .object({
    type: z.literal("usage.alerts.list.request"),
    requestId,
    live: z.literal(true).optional(),
  })
  .strict();
export const UsageAlertsListResponseSchema = z
  .object({
    type: z.literal("usage.alerts.list.response"),
    payload: z
      .object({
        requestId,
        alerts: z.array(BudgetAlertSchema).max(384),
        live: z.literal(true).optional(),
      })
      .strict(),
  })
  .strict();
export const UsageAlertClaimRequestSchema = z
  .object({
    type: z.literal("usage.alerts.claim.request"),
    requestId,
    alertId,
    live: z.literal(true).optional(),
  })
  .strict();
export const UsageAlertClaimResponseSchema = z
  .object({
    type: z.literal("usage.alerts.claim.response"),
    payload: z.object({ requestId, alert: BudgetAlertSchema.nullable() }).strict(),
  })
  .strict();
export const UsageAlertCompleteRequestSchema = z
  .object({
    type: z.literal("usage.alerts.complete.request"),
    requestId,
    alertId,
    outcome: z.enum(["presented", "unknown"]),
  })
  .strict();
export const UsageAlertCompleteResponseSchema = z
  .object({
    type: z.literal("usage.alerts.complete.response"),
    payload: z.object({ requestId, completed: z.literal(true) }).strict(),
  })
  .strict();
export const UsageInboundSchemas = [
  UsageQueryRequestSchema,
  UsageBudgetGetRequestSchema,
  UsageBudgetSetRequestSchema,
  UsageBudgetClearRequestSchema,
  UsageAlertsListRequestSchema,
  UsageAlertClaimRequestSchema,
  UsageAlertCompleteRequestSchema,
] as const;
export const UsageOutboundSchemas = [
  UsageQueryResponseSchema,
  UsageBudgetGetResponseSchema,
  UsageBudgetSetResponseSchema,
  UsageBudgetClearResponseSchema,
  UsageAlertsListResponseSchema,
  UsageAlertClaimResponseSchema,
  UsageAlertCompleteResponseSchema,
] as const;
export const UsageInboundSchema = z.discriminatedUnion("type", UsageInboundSchemas);
export const UsageOutboundSchema = z.discriminatedUnion("type", UsageOutboundSchemas);
export type UsageInboundMessage = z.infer<typeof UsageInboundSchema>;
export type UsageOutboundMessage = z.infer<typeof UsageOutboundSchema>;
