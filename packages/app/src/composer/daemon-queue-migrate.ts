import type { AgentAttachment, Assistant } from "@getpaseo/protocol/messages";
import type { QueuedInputResources } from "@getpaseo/protocol/queued-input-messages";
import type { AttachmentMetadata, ComposerAttachment } from "@/attachments/types";
import {
  splitComposerAttachmentsForSubmit,
  type ComposerAttachmentSubmitFormat,
} from "@/composer/attachments/submit";
import {
  enqueueComposerInputToDaemon,
  isQueuedMessageDaemonOwned,
  type DaemonEnqueuePort,
} from "@/composer/daemon-queue-enqueue";
import { resolveSessionResourceSelectionFromAssistant } from "@/composer/resource-selection";
import {
  MigrationLedger,
  stableQueuedInputId,
  type QueuedInputHostIdentity,
} from "@/composer/queued-input-ownership";

/**
 * One-time migration of legacy provably-undelivered local queue items to the
 * daemon's authoritative queued-input store. Each item is enqueued exactly once
 * through its original local message id (`stableQueuedInputId`), with a frozen
 * prompt (text + encoded images + attachments) and a frozen MCP/Skill resource
 * selection. Idempotency is delegated to the daemon store authority: a lost
 * enqueue reply is reconciled by the SAME id (never a fresh-id retry), and the
 * bounded, TTL-pruned migration ledger marks an item accepted only after actual
 * daemon acceptance.
 */

/** A local queue item eligible for one-time migration to the daemon. */
export interface LocalQueuedItemForMigration {
  id: string;
  text: string;
  attachments: ComposerAttachment[];
  selectedMcpServerIds?: string[];
  selectedSkillIds?: string[];
}

/**
 * Mirror of the server `buildAgentPrompt` content-block shape. Returns the
 * trimmed text when there are no images or attachments, otherwise a
 * `AgentPromptContentBlock[]` in the same order the server emits (chat-history
 * attachments, text, images, remaining attachments).
 */
export function buildFrozenQueuedPrompt(input: {
  text: string;
  images: Array<{ data: string; mimeType: string }>;
  attachments: AgentAttachment[];
}): string | unknown[] {
  const normalized = input.text.trim();
  const hasImages = input.images.length > 0;
  const hasAttachments = input.attachments.length > 0;
  if (!hasImages && !hasAttachments) {
    return normalized;
  }

  const chatHistoryAttachments: AgentAttachment[] = [];
  const otherAttachments: AgentAttachment[] = [];
  for (const attachment of input.attachments) {
    if (attachment.type === "text" && attachment.contextKind === "chat_history") {
      chatHistoryAttachments.push(attachment);
    } else {
      otherAttachments.push(attachment);
    }
  }

  const blocks: unknown[] = [...chatHistoryAttachments];
  if (normalized.length > 0) {
    blocks.push({ type: "text", text: normalized });
  }
  for (const image of input.images) {
    blocks.push({ type: "image", data: image.data, mimeType: image.mimeType });
  }
  blocks.push(...otherAttachments);
  return blocks;
}

export interface FrozenResourceResolver {
  assistant: Pick<Assistant, "resourceSelection"> | null;
  selectableMcpServerIds: readonly string[];
  selectableSkillIds: readonly string[];
}

/**
 * Frozen MCP/Skill selection for a queued item. Explicit per-item selections
 * win; otherwise the selection resolves from the assistant's `resourceSelection`
 * filtered to the currently selectable resources.
 */
export function resolveFrozenQueuedResources(
  item: LocalQueuedItemForMigration,
  resolver: FrozenResourceResolver,
): QueuedInputResources {
  if (item.selectedMcpServerIds !== undefined || item.selectedSkillIds !== undefined) {
    return {
      selectedMcpServerIds: item.selectedMcpServerIds ?? [],
      selectedSkillIds: item.selectedSkillIds ?? [],
    };
  }
  return resolveSessionResourceSelectionFromAssistant({
    assistant: resolver.assistant,
    selectableMcpServerIds: resolver.selectableMcpServerIds,
    selectableSkillIds: resolver.selectableSkillIds,
  });
}

export interface EncodeQueuedImages {
  (images: AttachmentMetadata[]): Promise<Array<{ data: string; mimeType: string }> | undefined>;
}

export interface MigrateLocalQueueItemsInput {
  client: DaemonEnqueuePort;
  agentId: string;
  host: QueuedInputHostIdentity;
  ledger: MigrationLedger;
  items: readonly LocalQueuedItemForMigration[];
  encodeImages: EncodeQueuedImages;
  resolveResources: (item: LocalQueuedItemForMigration) => QueuedInputResources;
  attachmentSubmitFormat?: ComposerAttachmentSubmitFormat;
}

export interface MigrateLocalQueueItemsResult {
  migrated: number;
  skipped: number;
  /** Stable original ids accepted by the daemon, so the caller can drop them locally. */
  migratedIds: string[];
}

/**
 * Single migration worker: iterates the given provably-undelivered local items
 * in order, skips anything already daemon-owned, and enqueues each remaining
 * item once via its stable original id with a frozen prompt and resource
 * selection. Callers guard concurrency so only one worker runs per queue.
 */
export async function migrateLocalQueueItemsToDaemon(
  input: MigrateLocalQueueItemsInput,
): Promise<MigrateLocalQueueItemsResult> {
  let migrated = 0;
  let skipped = 0;
  const migratedIds: string[] = [];
  for (const item of input.items) {
    if (isQueuedMessageDaemonOwned(input.ledger, item.id)) {
      skipped += 1;
      continue;
    }
    const wire = splitComposerAttachmentsForSubmit(item.attachments, {
      format: input.attachmentSubmitFormat,
    });
    const images = (await input.encodeImages(wire.images)) ?? [];
    const prompt = buildFrozenQueuedPrompt({
      text: item.text,
      images,
      attachments: wire.attachments,
    });
    const result = await enqueueComposerInputToDaemon({
      client: input.client,
      agentId: input.agentId,
      inputId: stableQueuedInputId(item.id),
      prompt,
      resources: input.resolveResources(item),
      host: input.host,
      ledger: input.ledger,
    });
    if (result.status === "accepted") {
      migrated += 1;
      migratedIds.push(item.id);
    } else {
      skipped += 1;
    }
  }
  return { migrated, skipped, migratedIds };
}
