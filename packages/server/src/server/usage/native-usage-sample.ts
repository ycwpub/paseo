import { z } from "zod";
import { ExactCostSchema } from "./decimal-cost.js";

export const NATIVE_SAMPLE_OBSERVATION_LIMIT = 64;
export const NATIVE_CURSOR_LIMIT = 2048;
export const NATIVE_CURSOR_TTL_MS = 30 * 86400_000;
export const NATIVE_COST_SEGMENT_LIMIT = 16;
const identity = z.string().min(1).max(512);
const sequence = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const value = z.number().finite().nonnegative();
const field = z.enum([
  "inputTokens",
  "cachedInputTokens",
  "cachedWriteTokens",
  "outputTokens",
  "totalCostUsd",
]);
const basis = z.enum(["invocation-cumulative", "session-cumulative", "delta", "unknown"]);
const generation = z.object({ id: identity, ordinal: sequence });
const pricing = z.object({
  kind: z.enum(["provider-estimate", "billed"]),
  pricingSource: z.enum(["unknown", "list", "managed", "cache-rate", "contract"]),
  currency: identity,
});
const evidence = z.object({
  source: identity,
  field,
  basis,
  // Provider-owned identity of this statistic, unique across native sessions.
  scopeId: identity,
  generation,
  coverage: z.enum(["complete", "main-loop", "unknown"]),
  model: identity.optional(),
  pricing: pricing.optional(),
});
export const NativeUsageObservationSchema = evidence
  .extend({
    value,
    sequence,
    baseline: z.object({ value, sequence }).optional(),
  })
  .refine(
    (observation) => !observation.baseline || observation.baseline.sequence < observation.sequence,
    {
      message: "Baseline must precede the observation",
    },
  );
// Overlapping native totals are retained evidence, not additive usage or prices.
export const NativeAuxiliaryObservationSchema = evidence
  .omit({ field: true, pricing: true })
  .extend({
    field: z.enum(["reasoningOutputTokens", "totalTokens"]),
    value,
    sequence,
  });
export type NativeAuxiliaryObservation = z.infer<typeof NativeAuxiliaryObservationSchema>;
export const NativeUsageSampleSchema = z.object({
  turnId: identity,
  nativeSessionId: identity.optional(),
  observations: z.array(NativeUsageObservationSchema).max(NATIVE_SAMPLE_OBSERVATION_LIMIT),
  auxiliaryObservations: z
    .array(NativeAuxiliaryObservationSchema)
    .max(NATIVE_SAMPLE_OBSERVATION_LIMIT)
    .optional(),
  unknownCoverage: z.boolean().optional(),
});
export type NativeUsageSample = z.infer<typeof NativeUsageSampleSchema>;
export type NativeUsageObservation = z.infer<typeof NativeUsageObservationSchema>;
export const NativeUsageCursorSchema = z.object({
  key: z.string().regex(/^[0-9a-f]{64}$/),
  generation,
  sequence,
  valueExact: ExactCostSchema,
  invocationId: identity,
  updatedAt: z.number().finite(),
});
export type NativeUsageCursor = z.infer<typeof NativeUsageCursorSchema>;
export const NativeCostSegmentSchema = z.object({
  pricing: pricing.optional(),
  generation,
  fromSequence: sequence,
  throughSequence: sequence,
  contributionExact: ExactCostSchema,
});
export type NativeCostSegment = z.infer<typeof NativeCostSegmentSchema>;
export const NativeAccountingObservationSchema = evidence.extend({
  key: z.string().regex(/^[0-9a-f]{64}$/),
  sequence,
  valueExact: ExactCostSchema,
  contributionExact: ExactCostSchema,
  baseline: z.object({ value, sequence }).optional(),
  baselineExact: ExactCostSchema.optional(),
  costSegments: z.array(NativeCostSegmentSchema).max(NATIVE_COST_SEGMENT_LIMIT).optional(),
  observed: z.boolean(),
  prefixUnknown: z.boolean(),
  resets: sequence,
});
export type NativeAccountingObservation = z.infer<typeof NativeAccountingObservationSchema>;
export const NativeAccountingSchema = z.object({
  observations: z.array(NativeAccountingObservationSchema).max(NATIVE_SAMPLE_OBSERVATION_LIMIT),
  unknownCoverage: z.boolean(),
  contextExcluded: z.literal(true).optional(),
  auxiliaryObservations: z
    .array(NativeAuxiliaryObservationSchema)
    .max(NATIVE_SAMPLE_OBSERVATION_LIMIT)
    .optional(),
  estimatedCostUsd: value.optional(),
  totalCostUsdExact: ExactCostSchema.optional(),
});
