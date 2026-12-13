import { createHash } from "node:crypto";
import type { DaemonDatabase } from "../database/index.js";
import type { ConnectorIdentity } from "./connector-service.js";

export interface MailArtifacts {
  put(
    item: string,
    name: string,
    mediaType: string,
    bytes: Uint8Array,
  ): { ref: string; digest: string };
  read(ref: string): {
    name: string;
    mediaType: string;
    size: number;
    digest: string;
    contentBase64: string;
  };
}
/** Immutable source-scoped artifacts; admission fails instead of discarding bytes or evicting live refs. */
export class MailAttachmentStore implements MailArtifacts {
  constructor(
    private readonly options: {
      db: DaemonDatabase;
      identity: ConnectorIdentity;
      authorize: (identity: ConnectorIdentity) => boolean;
      maxBytes?: number;
      maxSourceBytes?: number;
    },
  ) {}
  private guard() {
    if (!this.options.authorize(this.options.identity))
      throw new Error("Mail artifact access revoked");
  }
  put(item: string, name: string, mediaType: string, bytes: Uint8Array) {
    this.guard();
    if (bytes.byteLength > (this.options.maxBytes ?? 4 * 1024 * 1024))
      throw new Error("Mail attachment exceeds byte budget");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const ref = createHash("sha256")
      .update(JSON.stringify([item, name, mediaType, digest]))
      .digest("hex");
    const { ownerId, scopeId, connectorId } = this.options.identity;
    this.options.db.write((sql) => {
      this.guard();
      if (
        sql.get(
          "SELECT ref FROM connector_runtime_mail_artifacts WHERE owner=? AND scope=? AND connector=? AND ref=?",
          ownerId,
          scopeId,
          connectorId,
          ref,
        )
      )
        return;
      const total = sql.get<{ bytes: number; count: number }>(
        "SELECT COALESCE(SUM(size),0) bytes,COUNT(*) count FROM connector_runtime_mail_artifacts WHERE owner=? AND scope=? AND connector=?",
        ownerId,
        scopeId,
        connectorId,
      )!;
      if (
        total.bytes + bytes.byteLength > (this.options.maxSourceBytes ?? 64 * 1024 * 1024) ||
        total.count >= 2000
      )
        throw new Error("Mail source artifact storage budget exhausted");
      sql.run(
        "INSERT INTO connector_runtime_mail_artifacts VALUES (?,?,?,?,?,?,?,?,?)",
        ownerId,
        scopeId,
        connectorId,
        ref,
        name,
        mediaType,
        bytes.byteLength,
        digest,
        bytes,
      );
    });
    return { ref, digest };
  }
  read(ref: string) {
    this.guard();
    if (!/^[a-f0-9]{64}$/.test(ref)) throw new Error("Invalid mail artifact reference");
    const { ownerId, scopeId, connectorId } = this.options.identity;
    const row = this.options.db.read((sql) =>
      sql.get<{ name: string; mediaType: string; size: number; digest: string; bytes: Uint8Array }>(
        "SELECT name,media_type mediaType,size,digest,bytes FROM connector_runtime_mail_artifacts WHERE owner=? AND scope=? AND connector=? AND ref=?",
        ownerId,
        scopeId,
        connectorId,
        ref,
      ),
    );
    if (!row) throw new Error("Mail artifact not found");
    this.guard();
    return {
      name: row.name,
      mediaType: row.mediaType,
      size: row.size,
      digest: row.digest,
      contentBase64: Buffer.from(row.bytes).toString("base64"),
    };
  }
}
