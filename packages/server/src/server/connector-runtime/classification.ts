import {
  InboxSettlementSchema,
  InboxSourceTriageSchema,
  type InboxSettlement,
  type InboxSourceTriage,
} from "@getpaseo/protocol/personal-inbox";

/** Build the typed source triage a connector emits so generic ingest consumes its deterministic decision. */
export function connectorSourceTriage(input: {
  tier: string;
  reason: string;
  summary?: string;
}): InboxSourceTriage {
  return InboxSourceTriageSchema.parse(input);
}

/** Validate a connector's explicit source settlement (merged/closed/read/withdrawn). */
export function connectorSettlement(value: string): InboxSettlement {
  return InboxSettlementSchema.parse(value);
}

/** Normalize a connector disposition (e.g. GitHub triage/settlement) into Inbox wire fields. */
export function normalizeConnectorDisposition(raw: {
  triage?: { tier?: unknown; reason?: unknown; summary?: unknown };
  settlement?: unknown;
}): { sourceTriage?: InboxSourceTriage; settlement?: InboxSettlement } {
  const out: { sourceTriage?: InboxSourceTriage; settlement?: InboxSettlement } = {};
  if (raw.settlement !== undefined && raw.settlement !== null) {
    out.settlement = connectorSettlement(raw.settlement as InboxSettlement);
  }
  if (raw.triage) {
    out.sourceTriage = connectorSourceTriage({
      tier: typeof raw.triage.tier === "string" ? raw.triage.tier : "model",
      reason: typeof raw.triage.reason === "string" ? raw.triage.reason : "",
      summary: typeof raw.triage.summary === "string" ? raw.triage.summary : undefined,
    });
  }
  return out;
}
