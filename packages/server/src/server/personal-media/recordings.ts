import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  CreateRecordingSchema,
  RecordingSegmentSchema,
  RecordingControlSchema,
  RecordingBookmarkSchema,
  FinalizeRecordingSchema,
  SaveMinutesSchema,
  SetRecordingMaterialsSchema,
  MinutesCitationSchema,
  RecordingSchema,
  MediaMutationSchema,
  UpdateRecordingSchema,
  ReadRecordingSchema,
  type Recording,
  type RecordingAck,
  type RecordingSegment,
  type Minutes,
} from "@getpaseo/protocol/personal-media";
import {
  PersonalMediaStore,
  MediaError,
  digest,
  encode,
  bounded,
  readEntity,
  type PayloadRow,
} from "./store.js";
import { invalidateReviews } from "./invalidation.js";
import type { WriteSql } from "../database/index.js";

export interface StoredSegment {
  segment: RecordingSegment;
  ack: RecordingAck;
}
export interface TranscriptionPort {
  transcribe(input: {
    ownerId: string;
    recording: Recording;
    segments: (StoredSegment & { path: string })[];
    key: string;
  }): Promise<{
    lines: z.infer<typeof FinalizeRecordingSchema>["lines"];
    speakers: z.infer<typeof FinalizeRecordingSchema>["speakers"];
  }>;
}
export interface MinutesPort {
  generate(input: {
    ownerId: string;
    recording: Recording;
    key: string;
  }): Promise<Omit<z.infer<typeof SaveMinutesSchema>, "ownerId" | "id" | "expectedRevision">>;
}
export class RecordingService {
  constructor(
    readonly store: PersonalMediaStore,
    readonly mediaRoot: string,
  ) {}
  create(raw: z.input<typeof CreateRecordingSchema>): Recording {
    const input = CreateRecordingSchema.parse(raw);
    return this.store.create(
      "recording",
      RecordingSchema.parse({
        ...input,
        state: "recording",
        revision: 1,
        textRevision: 0,
        deleted: false,
        updatedAt: this.store.now(),
        bookmarks: [],
        speakers: [],
        finalLines: [],
      }),
    );
  }
  syncCreate(raw: z.input<typeof CreateRecordingSchema> & { key: string }): Recording {
    const input = CreateRecordingSchema.parse(raw);
    return this.store.database.write((sql) => {
      const row = sql.get<{ deleted: number }>(
        "SELECT deleted FROM personal_media_entities WHERE owner_id=? AND kind='recording' AND id=?",
        input.ownerId,
        input.id,
      );
      if (row?.deleted) throw new MediaError("DELETED");
      return this.store.replay(input.ownerId, "recording.create", raw.key, input, () =>
        this.create(input),
      );
    });
  }
  update(raw: z.input<typeof UpdateRecordingSchema>): Recording {
    const input = UpdateRecordingSchema.parse(raw);
    return this.store.mutate<Recording>("recording", input, (r) => ({
      ...r,
      title: input.title,
    }));
  }
  get(ownerId: string, id: string): Recording {
    return this.store.get("recording", ownerId, id);
  }
  list(input: { ownerId: string; limit?: number; offset?: number }): Recording[] {
    return this.store.list("recording", input);
  }
  mediaDirectory(ownerId: string, id: string): string {
    return join(this.mediaRoot, digest(ownerId), digest(id));
  }
  mediaPath(ownerId: string, id: string, sha256: string): string {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new MediaError("BAD_DIGEST");
    return join(this.mediaDirectory(ownerId, id), sha256);
  }
  segments(ownerId: string, id: string, limit = 100, offset = 0): StoredSegment[] {
    this.get(ownerId, id);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
      throw new MediaError("BAD_OFFSET");
    return this.store.database.read((sql) =>
      sql
        .all<{ payload: string; ack: string }>(
          "SELECT payload,ack FROM personal_media_segments WHERE owner_id=? AND recording_id=? ORDER BY sequence LIMIT ? OFFSET ?",
          ownerId,
          id,
          bounded(limit),
          offset,
        )
        .map((r) => ({
          segment: JSON.parse(r.payload),
          ack: JSON.parse(r.ack),
        })),
    );
  }
  async read(raw: z.input<typeof ReadRecordingSchema>) {
    const input = ReadRecordingSchema.parse(raw),
      recording = this.get(input.ownerId, input.id);
    const row = this.store.database.read((sql) =>
      sql.get<{ ack: string }>(
        "SELECT ack FROM personal_media_segments WHERE owner_id=? AND recording_id=? AND sequence=?",
        input.ownerId,
        input.id,
        input.sequence,
      ),
    );
    if (!row) throw new MediaError("NOT_FOUND");
    const ack = JSON.parse(row.ack) as RecordingAck;
    const file = await open(
      this.mediaPath(input.ownerId, input.id, ack.sha256),
      constants.O_RDONLY | constants.O_NOFOLLOW,
    );
    try {
      if ((await file.stat()).size !== ack.bytes) throw new MediaError("MEDIA_CORRUPT");
      const bytes = Buffer.alloc(Math.min(input.length, Math.max(0, ack.bytes - input.offset)));
      const { bytesRead } = await file.read(bytes, 0, bytes.length, input.offset);
      if (this.get(input.ownerId, input.id).revision !== recording.revision)
        throw new MediaError("REVISION_CONFLICT");
      return {
        bytesBase64: bytes.subarray(0, bytesRead).toString("base64"),
        totalBytes: ack.bytes,
        eof: input.offset + bytesRead >= ack.bytes,
      };
    } finally {
      await file.close();
    }
  }
  async append(raw: {
    ownerId: string;
    id: string;
    expectedRevision: number;
    segment: RecordingSegment;
    bytes: Uint8Array;
  }): Promise<RecordingAck> {
    const identity = MediaMutationSchema.parse(raw);
    const segment = RecordingSegmentSchema.parse(raw.segment);
    if (
      !(raw.bytes instanceof Uint8Array) ||
      !raw.bytes.byteLength ||
      raw.bytes.byteLength > 16 * 1024 * 1024
    )
      throw new MediaError("BAD_MEDIA_SIZE");
    const bytes = Buffer.from(raw.bytes);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const initial = this.get(identity.ownerId, identity.id);
    const prior = this.store.database.read((sql) =>
      sql.get<{ payload: string; ack: string }>(
        "SELECT payload,ack FROM personal_media_segments WHERE owner_id=? AND recording_id=? AND sequence=?",
        identity.ownerId,
        identity.id,
        segment.sequence,
      ),
    );
    if (
      prior &&
      (digest(JSON.parse(prior.payload)) !== digest(segment) ||
        JSON.parse(prior.ack).sha256 !== sha256)
    )
      throw new MediaError("SEGMENT_CONFLICT");
    if (!prior && initial.state !== "recording") throw new MediaError("INVALID_STATE");
    if (!prior && initial.revision !== identity.expectedRevision)
      throw new MediaError("REVISION_CONFLICT");
    const dir = this.mediaDirectory(identity.ownerId, identity.id);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const destination = this.mediaPath(identity.ownerId, identity.id, sha256);
    const temporary = join(dir, `.upload-${randomUUID()}`);
    try {
      const file = await open(
        temporary,
        constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY,
        0o600,
      );
      try {
        await file.writeFile(bytes);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, destination);
      const directory = await open(dir, constants.O_RDONLY);
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
      return this.store.database.write((sql) => {
        const recording = readEntity<Recording>(sql, "recording", identity.ownerId, identity.id);
        const existing = sql.get<{ payload: string; ack: string }>(
          "SELECT payload,ack FROM personal_media_segments WHERE owner_id=? AND recording_id=? AND sequence=?",
          identity.ownerId,
          identity.id,
          segment.sequence,
        );
        if (existing) {
          if (
            digest(JSON.parse(existing.payload)) !== digest(segment) ||
            JSON.parse(existing.ack).sha256 !== sha256
          )
            throw new MediaError("SEGMENT_CONFLICT");
          return JSON.parse(existing.ack) as RecordingAck;
        }
        if (recording.state !== "recording") throw new MediaError("INVALID_STATE");
        if (recording.revision !== identity.expectedRevision)
          throw new MediaError("REVISION_CONFLICT");
        const ack = {
          sequence: segment.sequence,
          sha256,
          bytes: bytes.length,
          revision: recording.revision + 1,
        };
        sql.run(
          "INSERT INTO personal_media_segments VALUES(?,?,?,?,?)",
          identity.ownerId,
          identity.id,
          segment.sequence,
          encode(segment),
          encode(ack),
        );
        invalidateReviews(this.store, sql, identity.ownerId);
        this.store.put(sql, "recording", {
          ...recording,
          revision: ack.revision,
          textRevision: recording.textRevision + 1,
          updatedAt: this.store.now(),
        });
        return ack;
      });
    } catch (error) {
      // A rejected late upload must not leave a deleted recording's private content behind.
      const deleted = this.store.database.read(
        (sql) =>
          sql.get<{ deleted: number }>(
            "SELECT deleted FROM personal_media_entities WHERE owner_id=? AND kind='recording' AND id=?",
            identity.ownerId,
            identity.id,
          )?.deleted,
      );
      if (deleted) await rm(destination, { force: true });
      throw error;
    } finally {
      await rm(temporary, { force: true });
    }
  }
  control(raw: z.input<typeof RecordingControlSchema>): Recording {
    const input = RecordingControlSchema.parse(raw);
    return this.store.mutate<Recording>("recording", input, (recording) => {
      const transitions = {
        pause: { from: ["recording"], to: "paused" },
        resume: { from: ["paused"], to: "recording" },
        stop: { from: ["recording", "paused"], to: "stopped" },
      } as const;
      const transition = transitions[input.operation];
      if (!(transition.from as readonly string[]).includes(recording.state))
        throw new MediaError("INVALID_STATE");
      return {
        ...recording,
        state: transition.to,
      };
    });
  }
  syncControl(raw: z.input<typeof RecordingControlSchema> & { key: string }): Recording {
    this.get(raw.ownerId, raw.id);
    return this.store.replay(raw.ownerId, "recording.control", raw.key, raw, () =>
      this.control(raw),
    );
  }
  bookmark(raw: z.input<typeof RecordingBookmarkSchema>): Recording {
    const input = RecordingBookmarkSchema.parse(raw);
    return this.store.mutate<Recording>("recording", input, (recording) =>
      RecordingSchema.parse({
        ...recording,
        bookmarks: [...recording.bookmarks, { positionMs: input.positionMs, label: input.label }],
      }),
    );
  }
  finalize(raw: z.input<typeof FinalizeRecordingSchema>): Recording {
    return this.setTranscript(raw, false);
  }
  setMaterials(raw: z.input<typeof SetRecordingMaterialsSchema>): Recording {
    const input = SetRecordingMaterialsSchema.parse(raw);
    if (new Set(input.materials.map((m) => m.id)).size !== input.materials.length)
      throw new MediaError("BAD_MATERIAL_REFERENCE");
    return this.store.mutate<Recording>("recording", input, (recording, sql) => {
      invalidateReviews(this.store, sql, input.ownerId);
      return { ...recording, materials: input.materials, textRevision: recording.textRevision + 1 };
    });
  }
  editTranscript(raw: z.input<typeof FinalizeRecordingSchema>): Recording {
    return this.setTranscript(raw, true);
  }
  private setTranscript(
    raw: z.input<typeof FinalizeRecordingSchema>,
    correction: boolean,
  ): Recording {
    const input = FinalizeRecordingSchema.parse(raw);
    return this.store.mutate<Recording>("recording", input, (recording, sql) => {
      if ((recording.state === "final") !== correction) throw new MediaError("INVALID_STATE");
      const sequences = new Set(
        sql
          .all<{ sequence: number }>(
            "SELECT sequence FROM personal_media_segments WHERE owner_id=? AND recording_id=? LIMIT 5001",
            input.ownerId,
            input.id,
          )
          .map((r) => r.sequence),
      );
      if (
        sequences.size > 5000 ||
        new Set(input.lines.map((l) => l.sequence)).size !== input.lines.length ||
        input.lines.some((l) => !sequences.has(l.sequence))
      )
        throw new MediaError("BAD_TRANSCRIPT");
      const speakers = new Set(input.speakers.map((s) => s.id));
      if (
        speakers.size !== input.speakers.length ||
        input.lines.some((l) => l.speakerId && !speakers.has(l.speakerId))
      )
        throw new MediaError("BAD_SPEAKERS");
      invalidateReviews(this.store, sql, input.ownerId);
      return {
        ...recording,
        state: "final",
        finalLines: input.lines,
        speakers: input.speakers,
        textRevision: recording.textRevision + 1,
      };
    });
  }
  async transcribe(ownerId: string, id: string, port: TranscriptionPort): Promise<Recording> {
    const recording = this.get(ownerId, id);
    const segments = this.store.database.read((sql) =>
      sql
        .all<{ payload: string; ack: string }>(
          "SELECT payload,ack FROM personal_media_segments WHERE owner_id=? AND recording_id=? ORDER BY sequence LIMIT 5001",
          ownerId,
          id,
        )
        .map((r) => ({
          segment: JSON.parse(r.payload) as RecordingSegment,
          ack: JSON.parse(r.ack) as RecordingAck,
        })),
    );
    if (segments.length > 5000) throw new MediaError("TOO_MANY_SEGMENTS");
    const result = await port.transcribe({
      ownerId,
      recording,
      segments: segments.map((s) => ({
        segment: s.segment,
        ack: s.ack,
        path: this.mediaPath(ownerId, id, s.ack.sha256),
      })),
      key: `transcribe:${digest([ownerId, id, recording.revision])}`,
    });
    return this.finalize({
      ...result,
      ownerId,
      id,
      expectedRevision: recording.revision,
    });
  }
  private validateMinutes(
    input: z.infer<typeof SaveMinutesSchema>,
    recording: Recording,
    sql: WriteSql,
  ) {
    if (recording.state !== "final") throw new MediaError("INVALID_STATE");
    const sequences = new Set(recording.finalLines.map((l) => l.sequence));
    if (input.citations.some((n) => !sequences.has(n))) throw new MediaError("BAD_CITATION");
    const materials = new Map((recording.materials ?? []).map((m) => [m.id, m]));
    const references = input.references ?? [],
      actions = input.structuredActions ?? [];
    if (
      new Set(references.map((m) => m.id)).size !== references.length ||
      references.some((m) => digest(m) !== digest(materials.get(m.id)))
    )
      throw new MediaError("BAD_MATERIAL_REFERENCE");
    if (new Set(actions.map((a) => a.id)).size !== actions.length)
      throw new MediaError("BAD_ACTION");
    for (const entry of [
      ...actions,
      ...(input.points ?? []),
      ...(input.decisions ?? []),
      ...(input.openQuestions ?? []),
    ]) {
      for (const citation of entry.citations) {
        if (citation.sequence !== undefined && !sequences.has(citation.sequence))
          throw new MediaError("BAD_CITATION");
        if (citation.materialId && !materials.has(citation.materialId))
          throw new MediaError("BAD_MATERIAL_REFERENCE");
        this.validateCitationTime(citation, input, sql);
      }
    }
  }
  private validateCitationTime(
    citation: z.infer<typeof MinutesCitationSchema>,
    input: { ownerId: string; id: string },
    sql: WriteSql,
  ) {
    if (citation.atMs === undefined || citation.sequence === undefined) return;
    const row = sql.get<PayloadRow>(
      "SELECT payload FROM personal_media_segments WHERE owner_id=? AND recording_id=? AND sequence=?",
      input.ownerId,
      input.id,
      citation.sequence,
    );
    const segment = row && (JSON.parse(row.payload) as RecordingSegment);
    if (!segment || citation.atMs < segment.startMs || citation.atMs > segment.endMs)
      throw new MediaError("BAD_CITATION");
  }
  saveMinutes(raw: z.input<typeof SaveMinutesSchema>): Minutes {
    const input = SaveMinutesSchema.parse(raw);
    return this.store.database.write((sql) => {
      let minutes!: Minutes;
      this.store.mutate<Recording>("recording", input, (recording) => {
        this.validateMinutes(input, recording, sql);
        const version =
          (sql.get<{ version: number }>(
            "SELECT MAX(version) AS version FROM personal_media_versions WHERE owner_id=? AND recording_id=?",
            input.ownerId,
            input.id,
          )?.version ?? 0) + 1;
        const { expectedRevision: _, ...content } = input;
        minutes = {
          ...content,
          version,
          sourceTextRevision: recording.textRevision,
          createdAt: this.store.now(),
        };
        sql.run(
          "INSERT INTO personal_media_versions VALUES(?,?,?,?)",
          input.ownerId,
          input.id,
          version,
          encode(minutes),
        );
        return recording;
      });
      return minutes;
    });
  }
  async generateMinutes(ownerId: string, id: string, port: MinutesPort): Promise<Minutes> {
    const recording = this.get(ownerId, id);
    if (recording.state !== "final") throw new MediaError("INVALID_STATE");
    const result = await port.generate({
      ownerId,
      recording,
      key: `minutes:${digest([ownerId, id, recording.revision])}`,
    });
    return this.saveMinutes({
      ...result,
      ownerId,
      id,
      expectedRevision: recording.revision,
    });
  }
  listMinutes(ownerId: string, id: string, limit = 100, offset = 0): Minutes[] {
    this.get(ownerId, id);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
      throw new MediaError("BAD_OFFSET");
    return this.store.database.read((sql) =>
      sql
        .all<PayloadRow>(
          "SELECT payload FROM personal_media_versions WHERE owner_id=? AND recording_id=? ORDER BY version DESC LIMIT ? OFFSET ?",
          ownerId,
          id,
          bounded(limit),
          offset,
        )
        .map((r) => JSON.parse(r.payload)),
    );
  }
  async delete(raw: z.input<typeof MediaMutationSchema>): Promise<Recording> {
    const input = MediaMutationSchema.parse(raw);
    const prior = this.store.database.read((sql) =>
      readEntity<Recording>(sql, "recording", input.ownerId, input.id, true),
    );
    if (prior.deleted) {
      await rm(this.mediaDirectory(input.ownerId, input.id), {
        recursive: true,
        force: true,
      });
      return prior;
    }
    const result = this.store.mutate<Recording>("recording", input, (recording, sql) => {
      sql.run(
        "DELETE FROM personal_media_segments WHERE owner_id=? AND recording_id=?",
        input.ownerId,
        input.id,
      );
      sql.run(
        "DELETE FROM personal_media_versions WHERE owner_id=? AND recording_id=?",
        input.ownerId,
        input.id,
      );
      sql.run(
        "DELETE FROM personal_media_receipts WHERE owner_id=? AND kind IN ('recording.control','recording.create') AND json_extract(payload,'$.id')=?",
        input.ownerId,
        input.id,
      );
      sql.run("DELETE FROM personal_media_blocks WHERE owner_id=?", input.ownerId);
      invalidateReviews(this.store, sql, input.ownerId, true);
      // Keep historical cursors, but redact deleted private content even in earlier sync entries.
      sql.run(
        "UPDATE personal_media_changes SET deleted=1,payload=? WHERE owner_id=? AND kind='recording' AND entity_id=?",
        encode({
          ownerId: input.ownerId,
          id: input.id,
          revision: recording.revision + 1,
          deleted: true,
          updatedAt: this.store.now(),
        }),
        input.ownerId,
        input.id,
      );
      return {
        ...recording,
        deleted: true,
        title: "Deleted recording",
        finalLines: [],
        materials: [],
        speakers: [],
        bookmarks: [],
      };
    });
    await rm(this.mediaDirectory(input.ownerId, input.id), {
      recursive: true,
      force: true,
    });
    return result;
  }
}
