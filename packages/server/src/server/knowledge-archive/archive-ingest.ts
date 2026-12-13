import { readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";
import {
  ArchiveDocumentInputSchema,
  type ArchiveAccess,
  type ArchiveDocumentInput,
  type ArchiveEntry,
} from "@getpaseo/protocol/knowledge-archive";
import { ArchiveError } from "./archive-access.js";
import type { AttachmentFile } from "./archive-artifacts.js";
import { digest } from "./archive-artifacts.js";
import type { KnowledgeArchiveService } from "./archive-service.js";

/**
 * Trusted ordinary-source ingestion. This is the importer the archive service was
 * missing: it turns documents, directories and ordered history batches into
 * `service.ingest` calls with the source's own cursor, so replay and cross-run
 * idempotency stay with the archive instead of an adapter's private memory.
 */
export class KnowledgeArchiveImporter {
  constructor(
    private readonly service: KnowledgeArchiveService,
    private readonly access: ArchiveAccess,
  ) {}

  /** Ingest one ordinary document, advancing the source cursor only on commit. */
  async importDocument(
    input: ArchiveDocumentInput,
    attachments: readonly AttachmentFile[] = [],
  ): Promise<void> {
    const parsed = ArchiveDocumentInputSchema.parse(input);
    const entry: ArchiveEntry = {
      id: parsed.entryId,
      version: parsed.version,
      title: parsed.title,
      category: parsed.category,
      summary: parsed.summary,
      body: parsed.body,
      entities: parsed.entities,
      points: parsed.points,
    };
    await this.service.ingest(this.access, {
      sourceId: parsed.sourceId,
      expectedCursor: this.service.getSource(this.access, parsed.sourceId).cursor,
      cursor: parsed.cursor,
      entry,
      attachments,
    });
  }

  /**
   * Ingest a directory of ordinary documents. Documents are identified by their
   * relative path, so a re-import replays every committed cursor and is a no-op.
   * Symlinks and paths that resolve outside the root are refused; a failed import
   * can simply be re-run, since committed files replay and the rest resume from
   * the source's current cursor.
   */
  async importDirectory(input: {
    sourceId: string;
    root: string;
    category?: ArchiveEntry["category"];
    include?: (relativePath: string) => boolean;
  }): Promise<{ imported: number; files: string[] }> {
    this.service.getSource(this.access, input.sourceId);
    const rootReal = await realpath(input.root);
    const files = await this.walkFiles(rootReal, rootReal);
    const result = { imported: 0, files: [] as string[] };
    for (const file of files) {
      const relative = path.relative(rootReal, file).split(path.sep).join("/");
      if (input.include && !input.include(relative)) continue;
      result.files.push(relative);
      const cursor = digest(`dir:${input.sourceId}:${relative}`);
      if (this.service.hasCursorReceipt(input.sourceId, cursor)) continue;
      const body = await readFile(file, "utf8");
      await this.service.ingest(this.access, {
        sourceId: input.sourceId,
        expectedCursor: this.service.getSource(this.access, input.sourceId).cursor,
        cursor,
        entry: {
          id: digest(`doc:${input.sourceId}:${relative}`),
          version: 1,
          title: relative,
          category: input.category ?? "document",
          summary: "",
          body,
          entities: [],
          points: [],
        },
        attachments: [],
      });
      result.imported++;
    }
    return result;
  }

  /** Ingest an ordered history batch, one cursor per document. */
  async importHistory(
    sourceId: string,
    items: readonly (ArchiveDocumentInput & { attachments?: readonly AttachmentFile[] })[],
  ): Promise<number> {
    let count = 0;
    for (const item of items) {
      if (item.sourceId !== sourceId)
        throw new ArchiveError("conflict", "History item source mismatch");
      await this.importDocument(item, item.attachments ?? []);
      count++;
    }
    return count;
  }

  private async walkFiles(rootReal: string, dir: string): Promise<string[]> {
    const out: string[] = [];
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isSymbolicLink())
        throw new ArchiveError("conflict", "Directory import refuses symlinks");
      if (entry.isDirectory()) {
        const real = await realpath(full);
        this.assertWithin(rootReal, real);
        out.push(...(await this.walkFiles(rootReal, full)));
      } else if (entry.isFile()) {
        const real = await realpath(full);
        this.assertWithin(rootReal, real);
        out.push(real);
      }
    }
    return out;
  }

  private assertWithin(rootReal: string, real: string): void {
    if (real !== rootReal && !real.startsWith(rootReal + path.sep))
      throw new ArchiveError("conflict", "Directory import escapes its root");
  }
}
