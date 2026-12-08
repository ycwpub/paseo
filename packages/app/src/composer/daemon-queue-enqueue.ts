import type {
  QueuedInputProjection,
  QueuedInputResources,
} from "@getpaseo/protocol/queued-input-messages";
import {
  MigrationLedger,
  stableQueuedInputId,
  type QueuedInputHostIdentity,
} from "@/composer/queued-input-ownership";

/**
 * Narrow daemon enqueue/reconcile port, satisfied structurally by `DaemonClient`.
 * The daemon's acceptance/receipt is the sole delivery truth.
 */
export interface DaemonEnqueuePort {
  enqueueQueuedInput(
    agentId: string,
    input: { inputId: string; prompt: string | unknown[]; resources: QueuedInputResources },
  ): Promise<{ record: QueuedInputProjection | null; error?: string }>;
  reconcileQueuedInput(
    agentId: string,
    inputId: string,
  ): Promise<{ record: QueuedInputProjection | null; error?: string }>;
}

export type EnqueueDaemonInputResult =
  | { status: "accepted"; record: QueuedInputProjection }
  | { status: "reconciled" }
  | { status: "failed"; error: string };

/**
 * Production enqueue orchestration: records the migration intent BEFORE the
 * daemon call, marks accepted only after actual daemon acceptance, and on a lost
 * reply reconciles by the SAME input id (never a fresh-id retry).
 */
export async function enqueueComposerInputToDaemon(input: {
  client: DaemonEnqueuePort;
  agentId: string;
  inputId: string;
  prompt: string | unknown[];
  resources: QueuedInputResources;
  host: QueuedInputHostIdentity;
  ledger: MigrationLedger;
}): Promise<EnqueueDaemonInputResult> {
  const { client, agentId, inputId, prompt, resources, host, ledger } = input;
  const intent = ledger.recordIntent({
    localMessageId: inputId,
    inputId,
    host,
    revision: 1,
  });
  if (!intent.ok) {
    if (intent.reason === "duplicate") return { status: "reconciled" };
    return { status: "failed", error: "host-conflict" };
  }
  try {
    const result = await client.enqueueQueuedInput(agentId, { inputId, prompt, resources });
    if (result.record) {
      ledger.markAccepted(inputId, host);
      return { status: "accepted", record: result.record };
    }
  } catch {
    // Lost reply — fall through to same-id reconcile.
  }
  try {
    const reconciled = await client.reconcileQueuedInput(agentId, inputId);
    if (reconciled.record) {
      ledger.markAccepted(inputId, host);
      return { status: "accepted", record: reconciled.record };
    }
  } catch {
    // Reconcile also lost; leave the intent for the sync hook's truthful view.
  }
  ledger.markUnknown(inputId, host);
  return { status: "reconciled" };
}

/** True when a queued message id is daemon-owned (already enqueued to the daemon). */
export function isQueuedMessageDaemonOwned(ledger: MigrationLedger, messageId: string): boolean {
  return ledger.reconcile(stableQueuedInputId(messageId)) !== null;
}

/** Bounded, TTL-pruned production migration ledger (frozen per host record). */
export const composerMigrationLedger = new MigrationLedger();
