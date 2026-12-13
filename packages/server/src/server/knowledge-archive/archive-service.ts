import { mkdir, readdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import {
  ArchiveAccessSchema,
  ArchiveEntrySchema,
  ArchiveSourceInputSchema,
  ArchivedRecordSchema,
  ArchiveCorrectInputSchema,
  type ArchiveAccess,
  type ArchiveEntry,
  type ArchiveSource,
  type ArchiveSourceInput,
  type ArchivedRecord,
  type ArchiveCorrectInput,
} from "@getpaseo/protocol/knowledge-archive";
import type { DaemonDatabase } from "../database/index.js";
import { ArchiveError, authorize, authorizeScope, readSource } from "./archive-access.js";
import { KnowledgeArchiveCatalog } from "./archive-catalog.js";
import { replaceContributions } from "./archive-index.js";
import { KnowledgeArchiveLearning, type ArchiveLearningOptions } from "./archive-learning.js";
export { ArchiveError, authorize, authorizeScope, readSource } from "./archive-access.js";
import {
  digest,
  publishArtifact,
  readArtifactRecord,
  type ArchiveFault,
  type AttachmentDigest,
  type AttachmentFile,
} from "./archive-artifacts.js";
import { readAttachmentFile } from "./archive-files.js";

export interface ArchiveServiceOptions {
  database: DaemonDatabase;
  root: string;
  fault?: ArchiveFault;
  learning?: ArchiveLearningOptions;
}
export interface IngestArchiveInput {
  sourceId: string;
  expectedCursor: string | null;
  cursor: string;
  entry: ArchiveEntry;
  attachments: readonly AttachmentFile[];
}
export interface ArchiveRecordRef {
  sourceId: string;
  entryId: string;
  revision?: number;
}
export interface ArchiveAttachmentRef extends ArchiveRecordRef {
  name: string;
}
export interface SetSourceEnabledInput {
  sourceId: string;
  expectedRevision: number;
  enabled: boolean;
}
export interface RecordRow {
  artifact: string;
  payload: string;
}
export class KnowledgeArchiveService {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly fault: ArchiveFault;
  readonly catalog: KnowledgeArchiveCatalog;
  readonly learning: KnowledgeArchiveLearning;
  constructor(private readonly options: ArchiveServiceOptions) {
    this.fault = options.fault ?? (() => {});
    this.catalog = new KnowledgeArchiveCatalog(options, (operation) => this.run(operation));
    this.learning = new KnowledgeArchiveLearning(options.database, options.learning, (operation) =>
      this.run(operation),
    );
  }
  private run<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.queue.then(operation);
    this.queue = result.catch(() => {});
    return result;
  }
  async recover(): Promise<void> {
    return this.run(async () => {
      const referenced = new Set(
        this.options.database.read((sql) =>
          sql
            .all<{ artifact: string }>("SELECT artifact FROM knowledge_archive_versions")
            .map((row) => row.artifact),
        ),
      );
      for (const directory of ["staging", "objects"]) {
        const root = path.join(this.options.root, directory);
        await mkdir(root, { recursive: true, mode: 0o700 });
        for (const name of await readdir(root)) {
          if (directory === "staging" || !referenced.has(name))
            await rm(path.join(root, name), { recursive: true, force: true });
        }
      }
      this.options.database.write((sql) => sql.run("DELETE FROM knowledge_archive_cleanup"));
      await this.learning.recoverPending();
    });
  }
  async registerSource(input: ArchiveSourceInput): Promise<ArchiveSource> {
    const parsed = ArchiveSourceInputSchema.parse(input);
    return this.run(async () =>
      this.options.database.write((sql) => {
        if (sql.get("SELECT id FROM knowledge_archive_sources WHERE id = ?", parsed.id))
          throw new ArchiveError("conflict", "Source already registered");
        const source: ArchiveSource = {
          ...parsed,
          cursor: null,
          revision: 1,
          forgotten: false,
        };
        sql.run(
          "INSERT INTO knowledge_archive_sources VALUES (?, ?, ?, ?, ?)",
          source.id,
          source.ownerId,
          source.scope.type,
          source.scope.type === "owner" ? "" : source.scope.id,
          JSON.stringify(source),
        );
        return source;
      }),
    );
  }
  async setSourceEnabled(
    access: ArchiveAccess,
    input: SetSourceEnabledInput,
  ): Promise<ArchiveSource> {
    ArchiveAccessSchema.parse(access);
    return this.run(async () =>
      this.options.database.write((sql) => {
        const source = readSource(sql, input.sourceId);
        authorizeScope(access, source);
        if (source.forgotten || source.revision !== input.expectedRevision)
          throw new ArchiveError("conflict", "Source changed or forgotten");
        const updated = {
          ...source,
          enabled: input.enabled,
          revision: source.revision + 1,
        };
        sql.run(
          "UPDATE knowledge_archive_sources SET payload = ? WHERE id = ?",
          JSON.stringify(updated),
          source.id,
        );
        return updated;
      }),
    );
  }
  async forgetSource(access: ArchiveAccess, sourceId: string): Promise<void> {
    ArchiveAccessSchema.parse(access);
    return this.run(async () => {
      const artifacts = this.options.database.write((sql) => {
        const source = readSource(sql, sourceId);
        authorizeScope(access, source);
        const rows = sql.all<{ artifact: string }>(
          "SELECT artifact FROM knowledge_archive_versions WHERE source_id = ?",
          sourceId,
        );
        for (const row of rows)
          sql.run("INSERT OR IGNORE INTO knowledge_archive_cleanup VALUES (?)", row.artifact);
        sql.run(
          "UPDATE knowledge_archive_sources SET payload = ? WHERE id = ?",
          JSON.stringify({
            ...source,
            enabled: false,
            forgotten: true,
            cursor: null,
            revision: source.revision + 1,
          }),
          sourceId,
        );
        sql.run("DELETE FROM knowledge_archive_records WHERE source_id = ?", sourceId);
        sql.run("DELETE FROM knowledge_archive_versions WHERE source_id = ?", sourceId);
        sql.run("DELETE FROM knowledge_archive_receipts WHERE source_id = ?", sourceId);
        for (const table of [
          "knowledge_archive_entities",
          "knowledge_archive_aliases",
          "knowledge_archive_points",
          "knowledge_archive_search",
        ])
          sql.run(`DELETE FROM ${table} WHERE source_id = ?`, sourceId);
        this.learning.markForgotten(sql, sourceId);
        return sql.all<{ artifact: string }>("SELECT artifact FROM knowledge_archive_cleanup");
      });
      await this.fault("forget-files");
      for (const row of artifacts) {
        await rm(path.join(this.options.root, "objects", row.artifact), {
          recursive: true,
          force: true,
        });
        this.options.database.write((sql) =>
          sql.run("DELETE FROM knowledge_archive_cleanup WHERE artifact = ?", row.artifact),
        );
      }
      await this.learning.recoverPending(sourceId);
    });
  }
  getSource(access: ArchiveAccess, sourceId: string): ArchiveSource {
    ArchiveAccessSchema.parse(access);
    return this.options.database.read((sql) => {
      const source = readSource(sql, sourceId);
      authorize(access, source);
      return source;
    });
  }
  /** Trusted importer idempotency check: whether a cursor has a committed receipt. */
  hasCursorReceipt(sourceId: string, cursor: string): boolean {
    return Boolean(
      this.options.database.read((sql) =>
        sql.get<{ one: number }>(
          "SELECT 1 AS one FROM knowledge_archive_receipts WHERE source_id = ? AND cursor = ?",
          sourceId,
          cursor,
        ),
      ),
    );
  }
  async ingest(access: ArchiveAccess, input: IngestArchiveInput): Promise<void> {
    const entry = ArchiveEntrySchema.parse(input.entry);
    ArchiveAccessSchema.parse(access);
    if (!input.cursor || input.cursor.length > 1024)
      throw new ArchiveError("conflict", "Invalid cursor");
    return this.run(async () => {
      const source = this.getSource(access, input.sourceId);
      if (input.attachments.length > 64) throw new ArchiveError("conflict", "Too many attachments");
      const attachmentDigests: AttachmentDigest[] = [];
      for (const file of input.attachments) {
        const { data, identity } = await readAttachmentFile(file.path);
        attachmentDigests.push({
          name: file.name,
          hash: digest(data),
          identity,
        });
      }
      const inputHash = digest(
        JSON.stringify({
          entry,
          expectedCursor: input.expectedCursor,
          attachments: attachmentDigests.map(({ name, hash }) => ({ name, hash })),
        }),
      );
      const receipt = this.options.database.read((sql) =>
        sql.get<{ digest: string }>(
          "SELECT digest FROM knowledge_archive_receipts WHERE source_id = ? AND cursor = ?",
          source.id,
          input.cursor,
        ),
      );
      if (receipt) {
        if (receipt.digest !== inputHash)
          throw new ArchiveError("conflict", "Cursor replay has different content");
        return;
      }
      if (source.cursor !== input.expectedCursor)
        throw new ArchiveError("conflict", "Stale source cursor");
      const previous = this.options.database.read((sql) =>
        sql.get<RecordRow>(
          "SELECT artifact, payload FROM knowledge_archive_records WHERE source_id = ? AND entry_id = ?",
          source.id,
          entry.id,
        ),
      );
      const prior = previous ? ArchivedRecordSchema.parse(JSON.parse(previous.payload)) : null;
      if (prior && entry.version <= prior.version)
        throw new ArchiveError("conflict", "Source version must increase");
      if (prior?.locked) throw new ArchiveError("locked", "Entry is locked");
      const published = await publishArtifact({
        root: this.options.root,
        record: {
          ...entry,
          sourceId: source.id,
          revision: prior ? prior.revision + 1 : 1,
          locked: false,
          attachments: [],
        },
        attachments: input.attachments,
        expectedAttachments: attachmentDigests,
        fault: this.fault,
      });
      await this.fault("before-commit");
      this.options.database.write((sql) => {
        const current = readSource(sql, source.id);
        authorize(access, current);
        if (current.revision !== source.revision || current.cursor !== input.expectedCursor)
          throw new ArchiveError("conflict", "Source changed during publication");
        const record = published.record;
        replaceContributions(sql, record);
        const payload = JSON.stringify({ ...record, body: "" });
        sql.run(
          "INSERT INTO knowledge_archive_versions VALUES (?, ?, ?, ?, ?)",
          source.id,
          entry.id,
          record.revision,
          published.artifact,
          payload,
        );
        sql.run(
          "INSERT OR REPLACE INTO knowledge_archive_records VALUES (?, ?, ?, ?, ?, ?)",
          source.id,
          entry.id,
          record.revision,
          entry.version,
          published.artifact,
          payload,
        );
        sql.run(
          "INSERT INTO knowledge_archive_receipts VALUES (?, ?, ?)",
          source.id,
          input.cursor,
          inputHash,
        );
        sql.run(
          "UPDATE knowledge_archive_sources SET payload = ? WHERE id = ?",
          JSON.stringify({
            ...current,
            cursor: input.cursor,
            revision: current.revision + 1,
          }),
          source.id,
        );
      });
    });
  }
  async correct(access: ArchiveAccess, input: ArchiveCorrectInput): Promise<ArchivedRecord> {
    const parsed = ArchiveCorrectInputSchema.parse(input);
    ArchiveAccessSchema.parse(access);
    if (parsed.entry.id !== parsed.entryId)
      throw new ArchiveError("conflict", "Correction entry identity mismatch");
    return this.run(async () => {
      const source = this.getSource(access, parsed.sourceId);
      const previous = this.row(access, parsed);
      const prior = ArchivedRecordSchema.parse(JSON.parse(previous.payload));
      await readArtifactRecord(this.options.root, previous.artifact, prior);
      if (prior.revision !== parsed.expectedRevision || prior.version !== parsed.entry.version)
        throw new ArchiveError("conflict", "Entry changed");
      const attachmentFiles = prior.attachments.map((attachment, index) => ({
        name: attachment.name,
        path: path.join(this.options.root, "objects", previous.artifact, `attachment-${index}`),
      }));
      const published = await publishArtifact({
        root: this.options.root,
        record: {
          ...parsed.entry,
          sourceId: source.id,
          revision: prior.revision + 1,
          locked: parsed.locked,
          attachments: [],
        },
        attachments: attachmentFiles,
        expectedAttachments: prior.attachments,
        fault: this.fault,
      });
      await this.fault("before-commit");
      this.options.database.write((sql) => {
        const current = readSource(sql, source.id);
        authorize(access, current);
        const row = sql.get<{ revision: number }>(
          "SELECT revision FROM knowledge_archive_records WHERE source_id = ? AND entry_id = ?",
          source.id,
          prior.id,
        );
        if (current.revision !== source.revision || row?.revision !== parsed.expectedRevision)
          throw new ArchiveError("conflict", "Entry changed during publication");
        const payload = JSON.stringify({ ...published.record, body: "" });
        sql.run(
          "INSERT INTO knowledge_archive_versions VALUES (?, ?, ?, ?, ?)",
          source.id,
          prior.id,
          published.record.revision,
          published.artifact,
          payload,
        );
        sql.run(
          "UPDATE knowledge_archive_records SET revision = ?, artifact = ?, payload = ? WHERE source_id = ? AND entry_id = ?",
          published.record.revision,
          published.artifact,
          payload,
          source.id,
          prior.id,
        );
        replaceContributions(sql, published.record);
      });
      return published.record;
    });
  }
  private row(access: ArchiveAccess, ref: ArchiveRecordRef): RecordRow {
    this.getSource(access, ref.sourceId);
    const row = this.options.database.read((sql) =>
      ref.revision === undefined
        ? sql.get<RecordRow>(
            "SELECT artifact, payload FROM knowledge_archive_records WHERE source_id = ? AND entry_id = ?",
            ref.sourceId,
            ref.entryId,
          )
        : sql.get<RecordRow>(
            "SELECT artifact, payload FROM knowledge_archive_versions WHERE source_id = ? AND entry_id = ? AND revision = ?",
            ref.sourceId,
            ref.entryId,
            ref.revision,
          ),
    );
    if (!row) throw new ArchiveError("not-found", "Archive entry not found");
    return row;
  }
  async read(access: ArchiveAccess, ref: ArchiveRecordRef): Promise<ArchivedRecord> {
    return this.run(async () => {
      const row = this.row(access, ref);
      const record = ArchivedRecordSchema.parse(JSON.parse(row.payload));
      const canonical = await readArtifactRecord(this.options.root, row.artifact, record);
      const body = await readFile(
        path.join(this.options.root, "objects", row.artifact, "body.txt"),
        "utf8",
      );
      if (body !== canonical.body)
        throw new ArchiveError("conflict", "Archive body checksum mismatch");
      return canonical;
    });
  }
  async readAttachment(access: ArchiveAccess, ref: ArchiveAttachmentRef): Promise<Buffer> {
    return this.run(async () => {
      const row = this.row(access, ref);
      const record = ArchivedRecordSchema.parse(JSON.parse(row.payload));
      const index = record.attachments.findIndex((attachment) => attachment.name === ref.name);
      if (index === -1) throw new ArchiveError("not-found", "Attachment not found");
      const { data } = await readAttachmentFile(
        path.join(this.options.root, "objects", row.artifact, `attachment-${index}`),
      );
      if (
        digest(data) !== record.attachments[index]!.hash ||
        data.length !== record.attachments[index]!.size
      )
        throw new ArchiveError("conflict", "Attachment checksum mismatch");
      return data;
    });
  }
}
