import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, expect, test } from "vitest";
import { openDaemonDatabase, type DaemonDatabase } from "../database/index.js";
import { personalMediaSchema } from "./schema.js";
import { PersonalMediaStore, digest } from "./store.js";
import { RecordingService } from "./recordings.js";
import { UrgentCallService } from "./urgent-calls.js";
import { effect } from "./effects.js";

let dir: string;
let db: DaemonDatabase;
let store: PersonalMediaStore;
let service: RecordingService;
const owner = "owner";
const segment = {
  sequence: 0,
  startMs: 0,
  endMs: 1000,
  mime: "audio/pcm" as const,
  text: "hello",
  speakerId: "s1",
};
const bytes = Buffer.from("real media bytes");
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "paseo-media-"));
  db = openDaemonDatabase({
    path: join(dir, "media.sqlite"),
    modules: [personalMediaSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalMediaStore(db);
  service = new RecordingService(store, join(dir, "files"));
});
afterEach(async () => {
  db.close();
  await rm(dir, { recursive: true, force: true });
});
function create(id = "recording") {
  return service.create({
    ownerId: owner,
    id,
    title: "Meeting",
    kind: "meeting",
    startedAt: "2026-12-12T00:00:00Z",
  });
}

test("ACK follows physical private bytes and duplicate ACK is stable across real SQLite restart", async () => {
  create();
  const ack = await service.append({
    ownerId: owner,
    id: "recording",
    expectedRevision: 1,
    segment,
    bytes,
  });
  const file = service.mediaPath(owner, "recording", ack.sha256);
  expect(await readFile(file)).toEqual(bytes);
  expect((await stat(file)).mode & 0o777).toBe(0o600);
  db.close();
  db = openDaemonDatabase({
    path: join(dir, "media.sqlite"),
    modules: [personalMediaSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalMediaStore(db);
  service = new RecordingService(store, join(dir, "files"));
  expect(
    await service.append({
      ownerId: owner,
      id: "recording",
      expectedRevision: 1,
      segment,
      bytes,
    }),
  ).toEqual(ack);
  expect(service.get(owner, "recording").revision).toBe(2);
  await expect(
    service.append({
      ownerId: owner,
      id: "recording",
      expectedRevision: 2,
      segment,
      bytes: Buffer.from("different"),
    }),
  ).rejects.toMatchObject({ code: "SEGMENT_CONFLICT" });
});

test("pause/bookmark/revision/final transcript/speakers and versioned minutes are authoritative", async () => {
  create();
  await service.append({
    ownerId: owner,
    id: "recording",
    expectedRevision: 1,
    segment,
    bytes,
  });
  const paused = service.control({
    ownerId: owner,
    id: "recording",
    expectedRevision: 2,
    operation: "pause",
  });
  await expect(
    service.append({
      ownerId: owner,
      id: "recording",
      expectedRevision: paused.revision,
      segment: { ...segment, sequence: 1 },
      bytes,
    }),
  ).rejects.toMatchObject({ code: "INVALID_STATE" });
  service.bookmark({
    ownerId: owner,
    id: "recording",
    expectedRevision: 3,
    positionMs: 500,
    label: "Decision",
  });
  service.control({
    ownerId: owner,
    id: "recording",
    expectedRevision: 4,
    operation: "stop",
  });
  const final = service.finalize({
    ownerId: owner,
    id: "recording",
    expectedRevision: 5,
    lines: [{ sequence: 0, text: "Final words", speakerId: "s1" }],
    speakers: [{ id: "s1", name: "Alice" }],
  });
  expect(final.state).toBe("final");
  expect(final.bookmarks).toHaveLength(1);
  const minutes = service.saveMinutes({
    ownerId: owner,
    id: "recording",
    expectedRevision: 6,
    title: "Decisions",
    summary: "Agreed",
    citations: [0],
    actions: ["Follow up"],
  });
  expect(minutes.version).toBe(1);
  service.saveMinutes({
    ownerId: owner,
    id: "recording",
    expectedRevision: 7,
    title: "Revised",
    summary: "Agreed again",
    citations: [0],
    actions: [],
  });
  expect(service.listMinutes(owner, "recording")).toHaveLength(2);
  expect(() =>
    service.finalize({
      ownerId: owner,
      id: "recording",
      expectedRevision: 6,
      lines: [],
      speakers: [],
    }),
  ).toThrow();
});

test("tombstones prevent late model results, segment uploads and offline recreation", async () => {
  create();
  await service.append({
    ownerId: owner,
    id: "recording",
    expectedRevision: 1,
    segment,
    bytes,
  });
  let release!: (value: { lines: { sequence: number; text: string }[]; speakers: never[] }) => void;
  const pending = service.transcribe(owner, "recording", {
    transcribe: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
  });
  await service.delete({
    ownerId: owner,
    id: "recording",
    expectedRevision: 2,
  });
  release({ lines: [{ sequence: 0, text: "late" }], speakers: [] });
  await expect(pending).rejects.toMatchObject({ code: "DELETED" });
  await expect(
    service.append({
      ownerId: owner,
      id: "recording",
      expectedRevision: 1,
      segment,
      bytes,
    }),
  ).rejects.toMatchObject({ code: "DELETED" });
  expect(() => create()).toThrow(expect.objectContaining({ code: "DELETED" }));
  expect(store.sync({ ownerId: owner, after: 0, limit: 100 }).changes.at(-1)).toMatchObject({
    entityId: "recording",
    deleted: true,
  });
  expect(service.list({ ownerId: owner })).toEqual([]);
});

test("stale edits and cross-owner reads fail; offline mutations replay once", () => {
  create();
  expect(() => service.get("stranger", "recording")).toThrow(
    expect.objectContaining({ code: "NOT_FOUND" }),
  );
  const mutation = {
    ownerId: owner,
    key: "phone:1",
    id: "recording",
    expectedRevision: 1,
    operation: "pause" as const,
  };
  const result = service.syncControl(mutation);
  expect(service.syncControl(mutation)).toEqual(result);
  expect(() =>
    service.control({
      ownerId: owner,
      id: "recording",
      expectedRevision: 1,
      operation: "stop",
    }),
  ).toThrow(expect.objectContaining({ code: "REVISION_CONFLICT" }));
  expect(() => store.sync({ ownerId: owner, after: 0, limit: 10000 })).toThrow();
});

test("offline create replays without resurrection; final corrections and generated minutes retain versions", async () => {
  const input = {
    ownerId: owner,
    id: "offline",
    title: "Offline",
    kind: "note" as const,
    startedAt: "2026-12-12T00:00:00Z",
    key: "device:create",
  };
  const created = service.syncCreate(input);
  expect(service.syncCreate(input)).toEqual(created);
  await service.append({
    ownerId: owner,
    id: input.id,
    expectedRevision: 1,
    segment,
    bytes,
  });
  const final = service.finalize({
    ownerId: owner,
    id: input.id,
    expectedRevision: 2,
    lines: [{ sequence: 0, text: "final" }],
    speakers: [],
  });
  const edited = service.editTranscript({
    ownerId: owner,
    id: input.id,
    expectedRevision: final.revision,
    lines: [{ sequence: 0, text: "corrected", speakerId: "s1" }],
    speakers: [{ id: "s1", name: "Alice" }],
  });
  expect(edited.textRevision).toBe(final.textRevision + 1);
  const minutes = await service.generateMinutes(owner, input.id, {
    generate: async ({ recording }) => ({
      title: recording.title,
      summary: recording.finalLines[0]!.text,
      citations: [0],
      actions: [],
    }),
  });
  expect(minutes.summary).toBe("corrected");
  const current = service.get(owner, input.id);
  service.update({
    ownerId: owner,
    id: input.id,
    expectedRevision: current.revision,
    title: "Renamed",
  });
  await service.delete({
    ownerId: owner,
    id: input.id,
    expectedRevision: current.revision + 1,
  });
  expect(() => service.syncCreate(input)).toThrow(expect.objectContaining({ code: "DELETED" }));
  expect(JSON.stringify(store.sync({ ownerId: owner, after: 0 }))).not.toContain("corrected");
});

test("concurrent duplicate segments receive the same durable ACK and late minutes cannot recreate deleted data", async () => {
  create();
  const upload = {
    ownerId: owner,
    id: "recording",
    expectedRevision: 1,
    segment,
    bytes,
  };
  const acks = await Promise.all([service.append(upload), service.append(upload)]);
  expect(acks[0]).toEqual(acks[1]);
  expect(service.segments(owner, "recording")).toHaveLength(1);
  const final = service.finalize({
    ownerId: owner,
    id: "recording",
    expectedRevision: 2,
    lines: [{ sequence: 0, text: "final" }],
    speakers: [],
  });
  let release!: (value: {
    title: string;
    summary: string;
    citations: number[];
    actions: string[];
  }) => void;
  const pending = service.generateMinutes(owner, "recording", {
    generate: () =>
      new Promise((r) => {
        release = r;
      }),
  });
  await service.delete({
    ownerId: owner,
    id: "recording",
    expectedRevision: final.revision,
  });
  release({ title: "late", summary: "private", citations: [0], actions: [] });
  await expect(pending).rejects.toMatchObject({ code: "DELETED" });
  expect(db.read((sql) => sql.all("SELECT * FROM personal_media_versions"))).toEqual([]);
  expect(
    await stat(service.mediaDirectory(owner, "recording")).catch(() => undefined),
  ).toBeUndefined();
});

test("real SQLite reopen preserves tombstones, abandoned effect claims and call-attempt budgets", async () => {
  const clock = () => "2026-12-12T08:00:00Z";
  store = new PersonalMediaStore(db, clock);
  service = new RecordingService(store, join(dir, "files"));
  create();
  await service.delete({
    ownerId: owner,
    id: "recording",
    expectedRevision: 1,
  });
  let dials = 0;
  const ports = {
    dial: async () => {
      dials++;
      return { externalId: "provider" };
    },
    stop: async () => {},
    fallback: async () => ({ receiptId: "fallback" }),
  };
  let calls = new UrgentCallService(store, ports);
  calls.createRule({
    ownerId: owner,
    id: "rule",
    enabled: true,
    timezone: "UTC",
    minSeverity: 5,
    maxAttempts: 2,
    dailyLimit: 1,
    spacingMs: 1000,
  });
  calls.create({
    ownerId: owner,
    id: "first",
    key: "incident-1",
    ruleId: "rule",
    severity: 8,
    title: "Urgent",
  });
  await calls.dispatch(owner, "first");
  db.write((sql) =>
    sql.run(
      "INSERT INTO personal_media_receipts VALUES(?,?,?,?,?)",
      owner,
      "review.voice",
      "abandoned",
      digest({}),
      JSON.stringify({ status: "claiming" }),
    ),
  );
  db.close();
  db = openDaemonDatabase({
    path: join(dir, "media.sqlite"),
    modules: [personalMediaSchema],
    logger: pino({ level: "silent" }),
  });
  store = new PersonalMediaStore(db, clock);
  service = new RecordingService(store, join(dir, "files"));
  calls = new UrgentCallService(store, ports);
  expect(() => create()).toThrow(expect.objectContaining({ code: "DELETED" }));
  await expect(
    effect(store, owner, "review.voice", "abandoned", {}, async () => ({
      receiptId: "duplicate",
    })),
  ).rejects.toMatchObject({ code: "EFFECT_IN_PROGRESS" });
  calls.create({
    ownerId: owner,
    id: "second",
    key: "incident-2",
    ruleId: "rule",
    severity: 8,
    title: "Urgent",
  });
  expect((await calls.dispatch(owner, "second")).state).toBe("completed");
  expect(dials).toBe(1);
  expect(store.effectHealth({ ownerId: owner })).toEqual(
    expect.arrayContaining([expect.objectContaining({ key: "abandoned", status: "claiming" })]),
  );
});
