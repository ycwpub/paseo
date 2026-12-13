import {
  ArchiveEntityQuerySchema,
  ArchiveKnowledgeQuerySchema,
  ArchiveRecordQuerySchema,
  ArchiveSearchInputSchema,
  ArchivePageInputSchema,
  ArchivedRecordSchema,
  ArchiveSourceSchema,
  type ArchiveAccess,
  type ArchiveCursor,
  type ArchiveEntityContribution,
  type ArchiveEntityQuery,
  type ArchiveKnowledgeContribution,
  type ArchiveKnowledgeQuery,
  type ArchiveRecordQuery,
  type ArchiveRecordSummary,
  type ArchiveSearchInput,
  type ArchivePage,
  type ArchiveSource,
} from "@getpaseo/protocol/knowledge-archive";
import type { DaemonDatabase, SqlValue } from "../database/index.js";
import { visibleSources, type SerializeArchive } from "./archive-access.js";
import { readArtifactRecord } from "./archive-artifacts.js";
import { fold, replaceContributions, searchTokens } from "./archive-index.js";

interface Row {
  source_id: string;
  entry_id: string;
  key: string;
  payload: string;
  source: string;
}
function page<T>(rows: Row[], limit: number, decode: (row: Row) => T): ArchivePage<T> {
  const items = rows.slice(0, limit);
  const last = items.at(-1);
  return {
    items: items.map(decode),
    next:
      rows.length > limit && last
        ? { sourceId: last.source_id, entryId: last.entry_id, key: last.key }
        : null,
  };
}
export class KnowledgeArchiveCatalog {
  constructor(
    private readonly options: { database: DaemonDatabase; root: string },
    private readonly serialize: SerializeArchive,
  ) {}
  listSources(
    access: ArchiveAccess,
    query: Parameters<typeof ArchivePageInputSchema.parse>[0] = {},
  ): ArchivePage<ArchiveSource> {
    const input = ArchivePageInputSchema.parse(query);
    const visible = visibleSources(access, input.scope, true);
    const rows = this.options.database.read((sql) =>
      sql.all<Row>(
        `SELECT s.id AS source_id, s.id AS entry_id, '' AS key, s.payload
      FROM knowledge_archive_sources s WHERE ${visible.clause} AND s.id > ? AND (? IS NULL OR s.id = ?)
      ORDER BY s.id LIMIT ?`,
        ...visible.values,
        input.after?.sourceId ?? "",
        input.sourceId ?? null,
        input.sourceId ?? null,
        input.limit + 1,
      ),
    );
    return page(rows, input.limit, (row) => ArchiveSourceSchema.parse(JSON.parse(row.payload)));
  }
  private rows(
    access: ArchiveAccess,
    input: ReturnType<typeof ArchivePageInputSchema.parse>,
    table: string,
    key: string,
    extra = "1",
    values: SqlValue[] = [],
  ): Row[] {
    const visible = visibleSources(access, input.scope);
    const after = input.after ?? { sourceId: "", entryId: "", key: "" };
    return this.options.database.read((sql) =>
      sql.all<Row>(
        `
      SELECT c.source_id, c.entry_id, ${key} AS key, c.payload, s.payload AS source
      FROM ${table} c JOIN knowledge_archive_sources s ON s.id = c.source_id
      WHERE ${visible.clause} AND (? IS NULL OR c.source_id = ?) AND ${extra}
      AND (c.source_id, c.entry_id, ${key}) > (?, ?, ?)
      ORDER BY c.source_id, c.entry_id, ${key} LIMIT ?`,
        ...visible.values,
        input.sourceId ?? null,
        input.sourceId ?? null,
        ...values,
        after.sourceId,
        after.entryId,
        after.key,
        input.limit + 1,
      ),
    );
  }
  listEntities(
    access: ArchiveAccess,
    query: ArchiveEntityQuery = {},
  ): ArchivePage<ArchiveEntityContribution> {
    const input = ArchiveEntityQuerySchema.parse(query);
    const rows = this.rows(
      access,
      input,
      "knowledge_archive_entities",
      "c.kind || ':' || c.entity_id",
      `(? IS NULL OR c.kind = ?) AND (? IS NULL OR c.entity_id = ?) AND
      (? IS NULL OR EXISTS (SELECT 1 FROM knowledge_archive_aliases a WHERE a.source_id = c.source_id AND a.entry_id = c.entry_id AND a.kind = c.kind AND a.entity_id = c.entity_id AND a.alias = ?))`,
      [
        input.kind ?? null,
        input.kind ?? null,
        input.id ?? null,
        input.id ?? null,
        input.alias ?? null,
        input.alias ? fold(input.alias) : null,
      ],
    );
    return page(rows, input.limit, (row) => ({
      ...JSON.parse(row.payload),
      sourceId: row.source_id,
      entryId: row.entry_id,
      scope: JSON.parse(row.source).scope,
      revision: this.recordRevision(row),
    }));
  }
  private recordRevision(row: Row): number {
    return this.options.database.read((sql) =>
      sql.get<{ revision: number }>(
        "SELECT revision FROM knowledge_archive_records WHERE source_id = ? AND entry_id = ?",
        row.source_id,
        row.entry_id,
      ),
    )!.revision;
  }
  listKnowledge(
    access: ArchiveAccess,
    query: ArchiveKnowledgeQuery = {},
  ): ArchivePage<ArchiveKnowledgeContribution> {
    const input = ArchiveKnowledgeQuerySchema.parse(query);
    const rows = this.rows(
      access,
      input,
      "knowledge_archive_points",
      "json_array(c.topic_id, c.point_id)",
      "(? IS NULL OR c.topic_id = ?) AND (? IS NULL OR c.kind = ?)",
      [input.topicId ?? null, input.topicId ?? null, input.kind ?? null, input.kind ?? null],
    );
    return page(rows, input.limit, (row) => ({
      ...JSON.parse(row.payload),
      sourceId: row.source_id,
      entryId: row.entry_id,
      scope: JSON.parse(row.source).scope,
      revision: this.recordRevision(row),
    }));
  }
  private recordFilter(input: ReturnType<typeof ArchiveRecordQuerySchema.parse>): {
    clause: string;
    values: SqlValue[];
  } {
    return {
      clause: `(? IS NULL OR json_extract(c.payload, '$.category') = ?) AND
      (? IS NULL OR EXISTS (SELECT 1 FROM knowledge_archive_entities e WHERE e.source_id = c.source_id AND e.entry_id = c.entry_id AND e.kind = ? AND e.entity_id = ?))`,
      values: [
        input.category ?? null,
        input.category ?? null,
        input.entity?.id ?? null,
        input.entity?.kind ?? null,
        input.entity?.id ?? null,
      ],
    };
  }
  listRecords(
    access: ArchiveAccess,
    query: ArchiveRecordQuery = {},
  ): ArchivePage<ArchiveRecordSummary> {
    const input = ArchiveRecordQuerySchema.parse(query);
    const filter = this.recordFilter(input);
    return page(
      this.rows(access, input, "knowledge_archive_records", "''", filter.clause, filter.values),
      input.limit,
      (row) => {
        const { body: _body, ...record } = ArchivedRecordSchema.parse(JSON.parse(row.payload));
        return record;
      },
    );
  }
  search(
    access: ArchiveAccess,
    query: ArchiveSearchInput,
  ): ArchivePage<ArchiveRecordSummary> & { scanned: number } {
    const input = ArchiveSearchInputSchema.parse(query);
    const terms = fold(input.query).trim().split(/\s+/u);
    if (terms.length > 16 || terms.some((term) => searchTokens(term).length === 0))
      return { items: [], next: null, scanned: 0 };
    const match = `${input.mode} : (${[...new Set(terms.flatMap(searchTokens))]
      .map((t) => `"${t}"`)
      .join(" AND ")})`;
    const filter = this.recordFilter(input);
    const visible = visibleSources(access, input.scope);
    const after = input.after ?? { sourceId: "", entryId: "" };
    const rows = this.options.database.read((sql) =>
      sql.all<Row & { text: string }>(
        `
      SELECT c.source_id, c.entry_id, '' AS key, c.payload, s.payload AS source,
        ix.${input.mode}_text AS text
      FROM knowledge_archive_search ix JOIN knowledge_archive_records c ON c.source_id = ix.source_id AND c.entry_id = ix.entry_id
      JOIN knowledge_archive_sources s ON s.id = c.source_id
      WHERE knowledge_archive_search MATCH ? AND ${visible.clause} AND ${filter.clause}
      AND (? IS NULL OR c.source_id = ?) AND (c.source_id, c.entry_id) > (?, ?)
      ORDER BY c.source_id, c.entry_id LIMIT 201`,
        match,
        ...visible.values,
        ...filter.values,
        input.sourceId ?? null,
        input.sourceId ?? null,
        after.sourceId,
        after.entryId,
      ),
    );
    const candidates = rows.slice(0, 200);
    const found = candidates.filter((row) => terms.every((term) => row.text.includes(term)));
    const result = page(found, input.limit, (row) => {
      const { body: _body, ...record } = ArchivedRecordSchema.parse(JSON.parse(row.payload));
      return record;
    });
    const last = candidates.at(-1);
    if (!result.next && rows.length > 200 && last)
      result.next = {
        sourceId: last.source_id,
        entryId: last.entry_id,
        key: "",
      };
    return { ...result, scanned: candidates.length };
  }
  async rebuildSearchIndex(
    access: ArchiveAccess,
    query: Parameters<typeof ArchivePageInputSchema.parse>[0] = {},
  ): Promise<{ scanned: number; next: ArchiveCursor | null }> {
    const input = ArchivePageInputSchema.parse(query);
    return this.serialize(async () => {
      const visible = visibleSources(access, input.scope, true);
      const after = input.after ?? { sourceId: "", entryId: "" };
      const rows = this.options.database.read((sql) =>
        sql.all<{
          source_id: string;
          entry_id: string;
          revision: number;
          artifact: string;
          source: string;
        }>(
          `
        SELECT c.source_id, c.entry_id, c.revision, c.artifact, s.payload AS source FROM knowledge_archive_records c
        JOIN knowledge_archive_sources s ON s.id = c.source_id WHERE ${visible.clause}
        AND (? IS NULL OR c.source_id = ?) AND (c.source_id, c.entry_id) > (?, ?)
        ORDER BY c.source_id, c.entry_id LIMIT ?`,
          ...visible.values,
          input.sourceId ?? null,
          input.sourceId ?? null,
          after.sourceId,
          after.entryId,
          input.limit,
        ),
      );
      const records = await Promise.all(
        rows.map(async (row) => {
          const source = JSON.parse(row.source);
          if (!source.enabled || source.forgotten) return null;
          return readArtifactRecord(this.options.root, row.artifact, {
            sourceId: row.source_id,
            id: row.entry_id,
            revision: row.revision,
          });
        }),
      );
      this.options.database.write((sql) =>
        rows.forEach((row, index) => {
          const record = records[index];
          if (record) replaceContributions(sql, record);
          else
            sql.run(
              "DELETE FROM knowledge_archive_search WHERE source_id = ? AND entry_id = ?",
              row.source_id,
              row.entry_id,
            );
        }),
      );
      const last = rows.at(-1);
      return {
        scanned: rows.length,
        next:
          rows.length === input.limit && last
            ? { sourceId: last.source_id, entryId: last.entry_id, key: "" }
            : null,
      };
    });
  }
}
