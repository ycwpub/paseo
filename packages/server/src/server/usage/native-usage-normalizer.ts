import { createHash } from "node:crypto";
import type {
  InvocationLedgerSnapshot,
  InvocationRow,
  InvocationUsage,
} from "./invocation-ledger.js";
import { costUnits, exactCost, projectCost } from "./decimal-cost.js";
import {
  NATIVE_CURSOR_LIMIT,
  NATIVE_CURSOR_TTL_MS,
  NATIVE_SAMPLE_OBSERVATION_LIMIT,
  NATIVE_COST_SEGMENT_LIMIT,
  NativeUsageSampleSchema,
  type NativeAccountingObservation,
  type NativeAuxiliaryObservation,
  type NativeUsageObservation,
  type NativeCostSegment,
  type NativeUsageCursor,
} from "./native-usage-sample.js";

export function markNativeCoverageUnknown(row: InvocationRow): void {
  row.nativeAccounting ??= { observations: [], unknownCoverage: false };
  row.nativeAccounting.unknownCoverage = true;
}
function observationKey(row: InvocationRow, observation: NativeUsageObservation): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        row.agentId,
        // Native scope is stable; late application session attribution is not cursor identity.
        observation.basis === "invocation-cumulative" ? row.invocationId : null,
        observation.source,
        observation.scopeId,
        observation.model ?? null,
        observation.field,
        observation.basis,
      ]),
    )
    .digest("hex");
}
function generationOrder(
  left: NativeUsageObservation["generation"],
  right: NativeUsageObservation["generation"],
): number | null {
  if (left.ordinal !== right.ordinal) return left.ordinal < right.ordinal ? -1 : 1;
  return left.id === right.id ? 0 : null;
}

/** Mutates only the locked ledger state; no separate cache or provider-derived assumptions. */
export function normalizeNativeUsage(
  state: InvocationLedgerSnapshot,
  row: InvocationRow,
  rawSample: unknown,
  now: number,
): void {
  const parsed = NativeUsageSampleSchema.safeParse(rawSample);
  if (!parsed.success) {
    markNativeCoverageUnknown(row);
    return;
  }
  const sample = parsed.data;
  if (
    row.turnId !== sample.turnId ||
    (sample.nativeSessionId && row.sessionId && row.sessionId !== sample.nativeSessionId)
  )
    return;
  row.nativeAccounting ??= { observations: [], unknownCoverage: false };
  if (sample.unknownCoverage) markNativeCoverageUnknown(row);
  for (const observation of sample.auxiliaryObservations ?? []) {
    const retained: NativeAuxiliaryObservation[] = (row.nativeAccounting.auxiliaryObservations ??=
      []);
    const index = retained.findIndex(
      (entry) =>
        entry.source === observation.source &&
        entry.scopeId === observation.scopeId &&
        entry.field === observation.field &&
        entry.generation.id === observation.generation.id &&
        entry.generation.ordinal === observation.generation.ordinal,
    );
    if (index >= 0) {
      if (retained[index]!.sequence < observation.sequence) retained[index] = observation;
    } else if (retained.length < NATIVE_SAMPLE_OBSERVATION_LIMIT) retained.push(observation);
    else markNativeCoverageUnknown(row);
  }
  state.nativeUsageCursors = (state.nativeUsageCursors ?? []).filter(
    (cursor) => cursor.updatedAt > now - NATIVE_CURSOR_TTL_MS,
  );
  for (const observation of sample.observations) normalizeObservation(state, row, observation, now);
  projectNativeUsage(row);
}

type NativeReading = Pick<NativeUsageCursor, "generation" | "sequence" | "valueExact">;
interface NormalizedIncrement {
  increment: bigint;
  observed: boolean;
  prefixUnknown: boolean;
  reset: boolean;
}
function contributionIncrement(
  observation: NativeUsageObservation,
  previous: NativeReading | undefined,
  hasContribution: boolean,
  order: number,
): NormalizedIncrement {
  const unknown = { increment: 0n, observed: false, prefixUnknown: true, reset: false };
  if (observation.basis === "unknown" || observation.coverage === "unknown") return unknown;
  const units = costUnits(observation.value);
  if (observation.basis === "delta")
    return {
      increment: units,
      observed: true,
      prefixUnknown: false,
      reset: !!previous && order > 0,
    };
  if (previous && (order > 0 || units < BigInt(previous.valueExact.coefficient)))
    return { ...unknown, reset: true };
  let baselineUnits: bigint | undefined;
  if (previous) baselineUnits = BigInt(previous.valueExact.coefficient);
  const nativeBaseline =
    observation.basis === "session-cumulative" ? observation.baseline : undefined;
  if (!hasContribution && nativeBaseline && units >= costUnits(nativeBaseline.value)) {
    if (!previous || nativeBaseline.sequence > previous.sequence)
      baselineUnits = costUnits(nativeBaseline.value);
  }
  if (baselineUnits !== undefined)
    return { increment: units - baselineUnits, observed: true, prefixUnknown: false, reset: false };
  if (observation.basis === "invocation-cumulative")
    return { increment: units, observed: true, prefixUnknown: false, reset: false };
  return unknown;
}
function baselineEvidence(
  observation: NativeUsageObservation,
  previous: NativeReading | undefined,
  reset: boolean,
): Pick<NativeAccountingObservation, "baseline" | "baselineExact"> {
  if (observation.basis !== "session-cumulative" || reset) return {};
  if (observation.baseline && (!previous || observation.baseline.sequence > previous.sequence))
    return {
      baseline: observation.baseline,
      baselineExact: exactCost(costUnits(observation.baseline.value)),
    };
  if (previous)
    return {
      baseline: { value: projectCost(previous.valueExact), sequence: previous.sequence },
      baselineExact: previous.valueExact,
    };
  return {};
}
function createContribution(
  key: string,
  observation: NativeUsageObservation,
  previous: NativeReading | undefined,
  reset: boolean,
): NativeAccountingObservation {
  return {
    key,
    source: observation.source,
    field: observation.field,
    basis: observation.basis,
    scopeId: observation.scopeId,
    model: observation.model,
    pricing: observation.pricing,
    coverage: observation.coverage,
    generation: observation.generation,
    sequence: observation.sequence,
    valueExact: exactCost(costUnits(observation.value)),
    contributionExact: exactCost(0n),
    prefixUnknown: false,
    observed: false,
    resets: 0,
    ...baselineEvidence(observation, previous, reset),
  };
}
function normalizeObservation(
  state: InvocationLedgerSnapshot,
  row: InvocationRow,
  observation: NativeUsageObservation,
  now: number,
): void {
  const accounting = row.nativeAccounting!;
  const key = observationKey(row, observation);
  let contribution = accounting.observations.find((entry) => entry.key === key);
  const cursor = state.nativeUsageCursors!.find((entry) => entry.key === key);
  // Retained row evidence also deduplicates after global cursor eviction.
  const previous = cursor ?? contribution;
  const order = previous ? generationOrder(observation.generation, previous.generation) : 0;
  if (
    order === null ||
    order < 0 ||
    (previous && order === 0 && observation.sequence <= previous.sequence)
  )
    return;
  if (!contribution && accounting.observations.length >= NATIVE_SAMPLE_OBSERVATION_LIMIT) {
    markNativeCoverageUnknown(row);
    return;
  }
  if (!cursor && state.nativeUsageCursors!.length >= NATIVE_CURSOR_LIMIT) {
    markNativeCoverageUnknown(row);
    return;
  }
  const units = costUnits(observation.value);
  const result = contributionIncrement(observation, previous, contribution !== undefined, order);
  if (!contribution) {
    contribution = createContribution(key, observation, previous, result.reset);
    accounting.observations.push(contribution);
  }
  applyContribution(row, contribution, observation, result, previous?.sequence);
  const nextCursor = {
    key,
    generation: observation.generation,
    sequence: observation.sequence,
    valueExact: exactCost(units),
    invocationId: row.invocationId,
    updatedAt: now,
  };
  if (cursor) Object.assign(cursor, nextCursor);
  else state.nativeUsageCursors!.push(nextCursor);
}
function applyContribution(
  row: InvocationRow,
  contribution: NativeAccountingObservation,
  observation: NativeUsageObservation,
  result: NormalizedIncrement,
  previousSequence?: number,
): void {
  const { increment, observed, prefixUnknown, reset } = result;
  if (observation.field === "totalCostUsd" && observed)
    recordCostSegment(row, contribution, observation, increment, previousSequence);
  contribution.contributionExact = exactCost(
    BigInt(contribution.contributionExact.coefficient) + increment,
  );
  contribution.valueExact = exactCost(costUnits(observation.value));
  contribution.sequence = observation.sequence;
  contribution.generation = observation.generation;
  contribution.observed ||= observed;
  contribution.prefixUnknown ||= prefixUnknown;
  contribution.resets += reset ? 1 : 0;
  // Preserve evidence gaps; later complete samples cannot claim the unknown prefix.
  if (observation.coverage !== "complete") contribution.coverage = observation.coverage;
  if (prefixUnknown || observation.coverage !== "complete")
    row.nativeAccounting!.unknownCoverage = true;
}

function isPriced(observation: Pick<NativeCostSegment, "pricing">): boolean {
  return observation.pricing?.currency === "USD" && observation.pricing.pricingSource !== "unknown";
}
function recordCostSegment(
  row: InvocationRow,
  contribution: NativeAccountingObservation,
  observation: NativeUsageObservation,
  increment: bigint,
  previousSequence?: number,
): void {
  const segments = (contribution.costSegments ??= []);
  const last = segments.at(-1);
  if (
    last &&
    JSON.stringify(last.pricing) === JSON.stringify(observation.pricing) &&
    generationOrder(observation.generation, last.generation) === 0 &&
    last.throughSequence === previousSequence
  ) {
    last.throughSequence = observation.sequence;
    last.contributionExact = exactCost(BigInt(last.contributionExact.coefficient) + increment);
  } else if (segments.length < NATIVE_COST_SEGMENT_LIMIT) {
    segments.push({
      pricing: observation.pricing,
      generation: observation.generation,
      fromSequence: observation.sequence,
      throughSequence: observation.sequence,
      contributionExact: exactCost(increment),
    });
  } else markNativeCoverageUnknown(row);
}
function projectNativeUsage(row: InvocationRow): void {
  const accounting = row.nativeAccounting!;
  const totals = new Map<NativeAccountingObservation["field"], bigint>();
  let estimate: bigint | undefined;
  for (const entry of accounting.observations) {
    if (!entry.observed) continue;
    const units = BigInt(entry.contributionExact.coefficient);
    if (entry.field === "totalCostUsd") {
      const cost = projectCostSegments(entry.costSegments ?? []);
      if (cost.priced !== undefined)
        totals.set(entry.field, (totals.get(entry.field) ?? 0n) + cost.priced);
      if (cost.estimate !== undefined) estimate = (estimate ?? 0n) + cost.estimate;
      accounting.unknownCoverage ||= cost.unknown;
      continue;
    }
    totals.set(entry.field, (totals.get(entry.field) ?? 0n) + units);
  }
  const usage: InvocationUsage = {};
  for (const [field, units] of totals) usage[field] = projectCost(exactCost(units));
  row.usage = totals.size ? usage : undefined;
  const cost = totals.get("totalCostUsd");
  accounting.totalCostUsdExact = cost === undefined ? undefined : exactCost(cost);
  accounting.estimatedCostUsd =
    estimate === undefined ? undefined : projectCost(exactCost(estimate));
}
function projectCostSegments(segments: NativeCostSegment[]) {
  let priced: bigint | undefined;
  let estimate: bigint | undefined;
  let unknown = false;
  for (const segment of segments) {
    const units = BigInt(segment.contributionExact.coefficient);
    if (isPriced(segment)) priced = (priced ?? 0n) + units;
    else {
      if (segment.pricing?.currency === "USD") estimate = (estimate ?? 0n) + units;
      unknown = true;
    }
  }
  return { priced, estimate, unknown };
}
