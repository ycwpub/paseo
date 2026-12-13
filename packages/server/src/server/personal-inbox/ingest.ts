import { isDeepStrictEqual } from "node:util";
import {
  InboxBatchSchema,
  InboxEventSchema,
  type InboxBatch,
  type InboxClassification,
  type InboxEvent,
  type InboxItem,
} from "@getpaseo/protocol/personal-inbox";
import type { DaemonDatabase } from "../database/index.js";
import type { WriteSql } from "../database/index.js";
import { classify, type InboxClassifier } from "./classification.js";
import {
  cursor,
  version,
  InboxError,
  loadItem,
  record,
  saveItem,
  settings,
  sourceKey,
} from "./store.js";

export interface IngestOptions {
  database: DaemonDatabase;
  now: () => number;
  newId: () => string;
  classifier?: InboxClassifier;
}
interface Prepared {
  event: InboxEvent;
  classification: InboxClassification | null;
}

function isReplay(existing: InboxEvent | null, event: InboxEvent): boolean {
  if (!existing) return false;
  if (!isDeepStrictEqual(existing, event))
    throw new InboxError("VERSION_COLLISION", "A source version is immutable");
  return true;
}

export async function ingest(options: IngestOptions, input: InboxBatch) {
  const batch = InboxBatchSchema.parse(input);
  batch.events = batch.events.map((event) =>
    InboxEventSchema.parse(JSON.parse(JSON.stringify(event))),
  );
  const policy = options.database.read((sql) => settings(sql, batch));
  const prepared: Prepared[] = [];
  const snapshots = new Map<string, InboxItem | null>();
  const seen = new Map<string, InboxEvent>();
  for (const event of batch.events) {
    if (event.source.kind !== batch.kind || event.source.account !== batch.account) {
      throw new InboxError("SOURCE_MISMATCH", "Event does not belong to this source cursor");
    }
    const key = sourceKey(event.source);
    const snapshot = options.database.read((sql) => ({
      previous: loadItem(sql, batch, key),
      version: version(sql, batch, key, event.version),
    }));
    if (!snapshots.has(key)) snapshots.set(key, snapshot.previous);
    const versionKey = JSON.stringify([key, event.version]);
    const replay = isReplay(seen.get(versionKey) ?? snapshot.version, event);
    seen.set(versionKey, event);
    const classification = replay
      ? null
      : await classify({
          context: batch,
          event,
          previous: snapshot.previous,
          settings: policy,
          classifier: options.classifier,
        });
    prepared.push({ event, classification });
  }
  return options.database.write((sql) => {
    const currentCursor = cursor(sql, batch);
    const allReplay = prepared.every((entry) =>
      isReplay(
        version(sql, batch, sourceKey(entry.event.source), entry.event.version),
        entry.event,
      ),
    );
    if (currentCursor !== batch.expectedCursor && !(currentCursor === batch.cursor && allReplay)) {
      throw new InboxError("CURSOR_CONFLICT", "The source cursor changed");
    }
    if (settings(sql, batch).revision !== policy.revision)
      throw new InboxError("CONCURRENT_CHANGE", "Rules changed during classification");
    for (const [key, snapshot] of snapshots) {
      if (
        (loadItem(sql, batch, key)?.revision ?? null) !== (snapshot?.revision ?? null) &&
        !allReplay
      ) {
        throw new InboxError("CONCURRENT_CHANGE", "Item changed during classification");
      }
    }
    let ingested = 0;
    let replayed = 0;
    for (const entry of prepared) {
      if (applyEvent(sql, options, batch, entry)) ingested++;
      else replayed++;
    }
    sql.run(
      "INSERT INTO personal_inbox_cursors VALUES (?,?,?,?,?) ON CONFLICT(owner,scope,kind,account) DO UPDATE SET cursor=excluded.cursor",
      batch.ownerId,
      batch.scopeId,
      batch.kind,
      batch.account,
      batch.cursor,
    );
    return { ingested, replayed };
  });
}

function applyEvent(
  sql: WriteSql,
  options: IngestOptions,
  batch: InboxBatch,
  entry: Prepared,
): boolean {
  const { event, classification } = entry;
  const key = sourceKey(event.source);
  if (isReplay(version(sql, batch, key, event.version), event)) return false;
  const previous = loadItem(sql, batch, key);
  if (previous && event.changedAt < previous.changedAt)
    throw new InboxError("STALE_VERSION", "A newer source event is already present");
  if (!classification) throw new InboxError("CONCURRENT_CHANGE", "Replay disappeared");
  sql.run(
    "INSERT INTO personal_inbox_versions VALUES (?,?,?,?,?)",
    batch.ownerId,
    batch.scopeId,
    key,
    event.version,
    JSON.stringify(event),
  );
  saveItem(sql, nextItem(batch, event, previous, classification, options));
  if (previous?.mergedInto) {
    const survivor = loadItem(sql, batch, previous.mergedInto);
    if (!survivor) throw new InboxError("CORRUPT_GROUP", "Merge survivor is missing");
    saveItem(sql, { ...survivor, done: null, draft: null, revision: survivor.revision + 1 });
  }
  record(sql, batch, {
    actionId: options.newId(),
    kind: "ingest",
    at: options.now(),
    data: { key, version: event.version },
  });
  return true;
}

function nextItem(
  batch: InboxBatch,
  event: InboxEvent,
  previous: InboxItem | null,
  classification: InboxClassification,
  options: IngestOptions,
): InboxItem {
  return {
    ...event,
    ownerId: batch.ownerId,
    scopeId: batch.scopeId,
    key: sourceKey(event.source),
    tier: classification.tier,
    classification,
    manualTier: previous?.manualTier ?? null,
    folderId: previous?.folderId ?? null,
    automaticClassification: classification.by === "manual" ? null : classification,
    muted: previous?.muted ?? false,
    revision: (previous?.revision ?? 0) + 1,
    // A new source version carrying an explicit settlement (merged/closed/read/withdrawn)
    // settles the item: the source itself reported the matter closed.
    done: event.settlement
      ? { actionId: options.newId(), version: event.version, at: options.now() }
      : null,
    draft: null,
    mergedInto: previous?.mergedInto ?? null,
    members: previous?.members ?? [],
    mergeActionId: previous?.mergeActionId ?? null,
    follow: previous?.follow ?? null,
  };
}
