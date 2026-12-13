import type { ArchivedRecord } from "@getpaseo/protocol/knowledge-archive";
import type { WriteSql } from "../database/index.js";

export function fold(text: string): string {
  return text.normalize("NFKC").toLowerCase();
}
function token(text: string): string {
  return `x${Buffer.from(text).toString("hex")}`;
}
// Character bigrams work without a language dictionary; exact phrase checking removes false positives.
export function searchTokens(text: string): string[] {
  const result = new Set<string>();
  for (const word of fold(text).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const chars = Array.from(word);
    for (let i = 0; i < chars.length; i++) {
      result.add(token(chars[i]!));
      if (i + 1 < chars.length) result.add(token(chars[i]! + chars[i + 1]!));
    }
  }
  return [...result];
}
export function replaceSearch(sql: WriteSql, record: ArchivedRecord): void {
  sql.run(
    "DELETE FROM knowledge_archive_search WHERE source_id = ? AND entry_id = ?",
    record.sourceId,
    record.id,
  );
  const summary = fold(`${record.title}\n${record.summary}`);
  const fulltext = fold(`${summary}\n${record.body}`);
  sql.run(
    "INSERT INTO knowledge_archive_search(fulltext, summary, fulltext_text, summary_text, source_id, entry_id) VALUES (?, ?, ?, ?, ?, ?)",
    searchTokens(fulltext).join(" "),
    searchTokens(summary).join(" "),
    fulltext,
    summary,
    record.sourceId,
    record.id,
  );
}
export function replaceContributions(sql: WriteSql, record: ArchivedRecord): void {
  for (const table of [
    "knowledge_archive_entities",
    "knowledge_archive_aliases",
    "knowledge_archive_points",
  ])
    sql.run(
      `DELETE FROM ${table} WHERE source_id = ? AND entry_id = ?`,
      record.sourceId,
      record.id,
    );
  for (const entity of record.entities) {
    sql.run(
      "INSERT INTO knowledge_archive_entities VALUES (?, ?, ?, ?, ?, ?)",
      record.sourceId,
      record.id,
      entity.kind,
      entity.id,
      record.revision,
      JSON.stringify({
        ...entity,
        aliases: [...new Set(entity.aliases)].sort(),
      }),
    );
    for (const alias of new Set([entity.name, ...entity.aliases].map(fold)))
      sql.run(
        "INSERT INTO knowledge_archive_aliases VALUES (?, ?, ?, ?, ?)",
        record.sourceId,
        record.id,
        entity.kind,
        entity.id,
        alias,
      );
  }
  for (const point of record.points)
    sql.run(
      "INSERT INTO knowledge_archive_points VALUES (?, ?, ?, ?, ?, ?, ?)",
      record.sourceId,
      record.id,
      point.topicId,
      point.id,
      point.kind,
      record.revision,
      JSON.stringify(point),
    );
  replaceSearch(sql, record);
}
