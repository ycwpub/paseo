import { z } from "zod";
import {
  InboxSourceTriageSchema,
  type InboxClassification,
  type InboxContext,
  type InboxEvent,
  type InboxItem,
  type InboxSettings,
  InboxTierSchema,
} from "@getpaseo/protocol/personal-inbox";
import { InboxError } from "./store.js";

/** Current triage criteria revision. Open "needs_you" items tiered under an older revision are re-sorted once. */
export const INBOX_TRIAGE_REV = 1;

const ResultSchema = z.object({
  tier: InboxTierSchema,
  reason: z.string().min(1),
  summary: z.string().max(200).optional(),
  urgent: z.boolean().optional(),
});
export type ClassifierResult = z.infer<typeof ResultSchema>;
export interface ClassifierInput extends InboxContext {
  event: InboxEvent;
  /** Current item state when re-sorting (retriage); absent on first ingestion. */
  previous?: InboxItem | null;
}
export type InboxClassifier = (input: ClassifierInput) => Promise<ClassifierResult>;

export function ruleClassification(
  event: InboxEvent,
  settings: InboxSettings,
): InboxClassification | null {
  const rule = settings.rules.find(
    (candidate) =>
      (!candidate.kind || candidate.kind === event.source.kind) &&
      (!candidate.account || candidate.account === event.source.account) &&
      (candidate.bodyIncludes === undefined || event.body.includes(candidate.bodyIncludes)),
  );
  return rule ? { tier: rule.tier, by: "rule", reason: rule.id } : null;
}

/** A connector's deterministic triage, consumed by generic ingest as the fallback before FYI. */
export function sourceTriageClassification(event: InboxEvent): InboxClassification | null {
  const triage = event.sourceTriage ? InboxSourceTriageSchema.parse(event.sourceTriage) : undefined;
  if (!triage || triage.tier === "model") return null;
  // A connector tier is provisional (like the original ruleTier): the model may re-sort it later via retriage.
  return {
    tier: triage.tier,
    by: "connector",
    reason: triage.reason,
    summary: triage.summary,
  };
}

export async function classify(input: {
  context: InboxContext;
  event: InboxEvent;
  previous: InboxItem | null;
  settings: InboxSettings;
  classifier?: InboxClassifier;
}): Promise<InboxClassification> {
  if (input.previous?.manualTier) {
    return { tier: input.previous.manualTier, by: "manual", reason: "manual override" };
  }
  const rule = ruleClassification(input.event, input.settings);
  if (rule) return rule;
  if (!input.classifier) {
    const connector = sourceTriageClassification(input.event);
    if (connector) return connector;
    return { tier: "fyi", by: "default", reason: "AI not configured" };
  }
  try {
    const result = ResultSchema.parse(
      await input.classifier({ ...input.context, event: input.event, previous: input.previous }),
    );
    return { ...result, by: "ai", triageRev: INBOX_TRIAGE_REV };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new InboxError("CLASSIFIER_FAILED", message);
  }
}
