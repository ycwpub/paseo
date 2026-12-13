import type { WriteSql } from "../database/index.js";
import { PersonalMediaStore } from "./store.js";

export function invalidateReviews(
  store: PersonalMediaStore,
  sql: WriteSql,
  ownerId: string,
  redact = false,
) {
  const now = store.now();
  const redaction = redact
    ? ", '$.summary','', '$.blocks',json('[]'), '$.actions',json('[]'), '$.pages',json('[]'), '$.digests',json('[]'), '$.fingerprint',''"
    : "";
  const where = `owner_id=? AND kind='review' AND deleted=0${
    redact ? "" : " AND json_extract(payload,'$.state')<>'stale'"
  }`;
  const next = `json_set(payload,'$.state','stale','$.revision',revision+1,'$.updatedAt',?${redaction})`;
  if (redact)
    sql.run(
      "UPDATE personal_media_changes SET payload=json_set(payload,'$.summary','','$.blocks',json('[]'),'$.actions',json('[]'),'$.pages',json('[]'),'$.digests',json('[]'),'$.fingerprint','') WHERE owner_id=? AND kind='review'",
      ownerId,
    );
  // Bulk SQL avoids silently missing reviews after an arbitrary read limit.
  sql.run(
    `INSERT INTO personal_media_changes(owner_id,kind,entity_id,revision,deleted,payload) SELECT owner_id,kind,id,revision+1,deleted,${next} FROM personal_media_entities WHERE ${where}`,
    now,
    ownerId,
  );
  sql.run(
    `UPDATE personal_media_entities SET payload=${next},revision=revision+1,updated_at=? WHERE ${where}`,
    now,
    now,
    ownerId,
  );
}
