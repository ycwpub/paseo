import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  ArchiveLoopPageSchema,
  type ArchiveAccess,
  type ArchiveLoopItem,
  type ArchiveLoopPage,
  type ArchiveLoopResult,
} from "@getpaseo/protocol/knowledge-archive";
import { ArchiveError } from "./archive-access.js";
import type { AttachmentFile } from "./archive-artifacts.js";
import { digest } from "./archive-artifacts.js";
import type { KnowledgeArchiveService } from "./archive-service.js";

/**
 * The connector-to-archive loop contract. A connector exposes a read port that
 * yields `ArchiveLoopPage`s; this loop ingests every item through the archive
 * service's durable cursor/receipt transaction, staging connector bytes as
 * physical files first. Replayed pages advance no cursor and are counted as
 * `replayed`, matching the Inbox sync result shape.
 */
export interface ArchiveLoopPort {
  readPage(input: {
    cursor: string | null;
    limit: number;
    signal?: AbortSignal;
  }): Promise<ArchiveLoopPage>;
}

export interface ArchiveLoopOptions {
  maxPages?: number;
  limit?: number;
  signal?: AbortSignal;
}

async function stageAttachments(items: ArchiveLoopItem[]): Promise<{
  dir: string;
  filesByItem: AttachmentFile[][];
}> {
  const dir = await mkdtemp(path.join(tmpdir(), "archive-loop-"));
  try {
    const filesByItem = await Promise.all(
      items.map(async (item) => {
        const files: AttachmentFile[] = [];
        for (const attachment of item.attachments) {
          const bytes = Buffer.from(attachment.contentBase64, "base64");
          if (digest(bytes) !== attachment.digest || bytes.length !== attachment.size)
            throw new ArchiveError("conflict", "Archive loop attachment digest mismatch");
          const file = path.join(dir, `${item.entryId}-${attachment.name}`);
          await writeFile(file, bytes, { mode: 0o600 });
          files.push({ name: attachment.name, path: file });
        }
        return files;
      }),
    );
    return { dir, filesByItem };
  } catch (error) {
    await rm(dir, { recursive: true, force: true });
    throw error;
  }
}

// oxlint-disable-next-line complexity -- The page/item loop and replay accounting are deliberately linear and guarded.
export async function runArchiveLoop(input: {
  service: KnowledgeArchiveService;
  access: ArchiveAccess;
  sourceId: string;
  port: ArchiveLoopPort;
  options?: ArchiveLoopOptions;
}): Promise<ArchiveLoopResult> {
  const { service, access, sourceId, port } = input;
  const maxPages = input.options?.maxPages ?? 10;
  if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 100)
    throw new ArchiveError("conflict", "Invalid archive loop page budget");
  const limit = input.options?.limit ?? 200;
  const result: ArchiveLoopResult = { pages: 0, ingested: 0, replayed: 0, hasMore: false };
  let expected = service.getSource(access, sourceId).cursor;
  for (let pageNumber = 0; pageNumber < maxPages; pageNumber++) {
    input.options?.signal?.throwIfAborted();
    const page = ArchiveLoopPageSchema.parse(
      await port.readPage({ cursor: expected, limit, signal: input.options?.signal }),
    );
    input.options?.signal?.throwIfAborted();
    if (page.hasMore && page.cursor === expected)
      throw new ArchiveError("conflict", "Archive connector did not advance its cursor");
    const staged = await stageAttachments(page.items);
    try {
      for (const [index, item] of page.items.entries()) {
        const itemCursor = item.cursor ?? `${page.cursor}:${item.entryId}`;
        if (service.hasCursorReceipt(sourceId, itemCursor)) {
          result.replayed++;
          continue;
        }
        await service.ingest(access, {
          sourceId,
          expectedCursor: service.getSource(access, sourceId).cursor,
          cursor: itemCursor,
          entry: {
            id: item.entryId,
            version: item.version,
            title: item.title,
            category: item.category,
            summary: item.summary,
            body: item.body,
            entities: item.entities,
            points: item.points,
          },
          attachments: staged.filesByItem[index] ?? [],
        });
        result.ingested++;
        expected = service.getSource(access, sourceId).cursor;
      }
    } finally {
      await rm(staged.dir, { recursive: true, force: true });
    }
    result.pages++;
    result.hasMore = page.hasMore;
    if (!page.hasMore) break;
  }
  return result;
}
