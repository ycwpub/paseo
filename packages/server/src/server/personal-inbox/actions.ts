import { z } from "zod";
import {
  InboxActionSchema,
  InboxDraftSchema,
  InboxTargetsSchema,
  type InboxAction,
  type InboxDraft,
  type InboxItem,
  type InboxTargets,
} from "@getpaseo/protocol/personal-inbox";
import type { WriteSql } from "../database/index.js";
import { InboxError, loadItem, operation, record, requireItem, saveItem } from "./store.js";
import { SnapshotSchema, snapshot } from "./snapshots.js";

const ActionData = z.object({
  fingerprint: z.string().optional(),
  snapshots: z.array(SnapshotSchema),
  survivorKey: z.string().optional(),
});

function fingerprint(input: InboxTargets): string {
  return JSON.stringify([...input.targets].sort((a, b) => a.key.localeCompare(b.key)));
}

function previousAction(sql: WriteSql, input: InboxTargets, kind: string) {
  const previous = operation(sql, input, input.actionId);
  if (!previous) return null;
  if (previous.kind !== kind)
    throw new InboxError("ACTION_CONFLICT", "Action ID already has a different request");
  const data = ActionData.parse(JSON.parse(previous.data));
  if (data.fingerprint !== fingerprint(input))
    throw new InboxError("ACTION_CONFLICT", "Action ID already has a different request");
  return data;
}

function targets(sql: WriteSql, input: InboxTargets): InboxItem[] {
  if (new Set(input.targets.map((target) => target.key)).size !== input.targets.length)
    throw new InboxError("DUPLICATE_TARGET", "Each source appears once");
  return input.targets.map((target) => requireItem(sql, { ...input, ...target }));
}

export function saveDraft(sql: WriteSql, input: InboxDraft, actionId: string, at: number) {
  const parsed = InboxDraftSchema.parse(input);
  const item = requireItem(sql, parsed);
  const before = snapshot(item);
  item.draft = { body: parsed.body, version: item.version };
  item.revision++;
  saveItem(sql, item);
  record(sql, parsed, {
    actionId,
    kind: "draft",
    at,
    data: { key: item.key, version: item.version, snapshots: [before] },
  });
  return item;
}

export function batchDone(sql: WriteSql, raw: InboxTargets, at: number) {
  const input = InboxTargetsSchema.parse(raw);
  const previous = previousAction(sql, input, "done");
  if (previous)
    return {
      actionId: input.actionId,
      changed: previous.snapshots.map((change) => change.before.key),
    };
  const items = targets(sql, input);
  const keys = new Set(items.map((item) => item.key));
  for (const item of items) {
    if (item.members.some((key) => !keys.has(key)))
      throw new InboxError(
        "INCOMPLETE_GROUP",
        "Done must include expected versions of every merged source",
      );
    if (item.mergedInto && !keys.has(item.mergedInto))
      throw new InboxError("INCOMPLETE_GROUP", "Done must include the merge survivor");
  }
  const snapshots = items.map(snapshot);
  for (const item of items) {
    item.done = { actionId: input.actionId, version: item.version, at };
    item.revision++;
    saveItem(sql, item);
  }
  record(sql, input, {
    actionId: input.actionId,
    kind: "done",
    at,
    data: { fingerprint: fingerprint(input), snapshots },
  });
  return { actionId: input.actionId, changed: items.map((item) => item.key) };
}

export function merge(sql: WriteSql, raw: InboxTargets, at: number) {
  const input = InboxTargetsSchema.parse(raw);
  const previous = previousAction(sql, input, "merge");
  if (previous) return { actionId: input.actionId, survivorKey: previous.survivorKey! };
  const selected = targets(sql, input);
  const roots = selected.filter((item) => !item.mergedInto);
  if (roots.length < 2) throw new InboxError("INVALID_MERGE", "Select at least two top-level rows");
  const keys = new Set(selected.map((item) => item.key));
  for (const item of selected) {
    if (
      item.members.some((key) => !keys.has(key)) ||
      (item.mergedInto && !keys.has(item.mergedInto))
    ) {
      throw new InboxError(
        "INCOMPLETE_GROUP",
        "Merge must include expected versions of every merged source",
      );
    }
  }
  const all = selected;
  if (all.length > 20) throw new InboxError("MERGE_LIMIT", "A group holds at most twenty sources");
  const survivor = [...roots].sort(
    (a, b) => b.changedAt - a.changedAt || a.key.localeCompare(b.key),
  )[0]!;
  const snapshots = all.map(snapshot);
  for (const item of all) {
    item.mergedInto = item.key === survivor.key ? null : survivor.key;
    item.members =
      item.key === survivor.key
        ? all.filter((member) => member.key !== survivor.key).map((member) => member.key)
        : [];
    item.mergeActionId = input.actionId;
    item.done = null;
    item.draft = null;
    item.revision++;
    saveItem(sql, item);
  }
  record(sql, input, {
    actionId: input.actionId,
    kind: "merge",
    at,
    data: { fingerprint: fingerprint(input), snapshots, survivorKey: survivor.key },
  });
  return { actionId: input.actionId, survivorKey: survivor.key };
}

export function undo(sql: WriteSql, raw: InboxAction, at: number, requiredKind?: string) {
  const input = InboxActionSchema.parse(raw);
  const previous = operation(sql, input, input.actionId);
  if (!previous || (requiredKind && previous.kind !== requiredKind))
    throw new InboxError("NOT_FOUND", "Action not found in this owner and scope");
  const undoId = JSON.stringify(["undo", input.actionId]);
  const alreadyUndone = operation(sql, input, undoId);
  if (alreadyUndone) {
    if (
      alreadyUndone.kind !== "undo" ||
      JSON.parse(alreadyUndone.data).targetActionId !== input.actionId
    ) {
      throw new InboxError("ACTION_CONFLICT", "Undo ID belongs to another operation");
    }
    return { actionId: input.actionId, undone: true };
  }
  if (!["done", "merge", "update", "draft"].includes(previous.kind))
    throw new InboxError("NOT_UNDOABLE", "This operation cannot be undone");
  const data = ActionData.parse(JSON.parse(previous.data));
  for (const change of data.snapshots) {
    const item = loadItem(sql, input, change.before.key);
    if (!item) throw new InboxError("UNDO_CONFLICT", "Action no longer owns this item");
    if (requiredKind === "merge") {
      if (item.mergeActionId !== input.actionId)
        throw new InboxError("UNDO_CONFLICT", "Action no longer owns this merge");
      const { mergedInto, members, mergeActionId } = change.before;
      saveItem(sql, {
        ...item,
        mergedInto,
        members,
        mergeActionId,
        done: null,
        draft: null,
        revision: item.revision + 1,
      });
    } else {
      if (item.version !== change.before.version)
        throw new InboxError("UNDO_CONFLICT", "Action no longer owns this source version");
      if (item.revision !== change.afterRevision)
        throw new InboxError("UNDO_CONFLICT", "Action no longer owns this revision");
      saveItem(sql, { ...change.before, revision: item.revision + 1 });
    }
  }
  record(sql, input, {
    actionId: undoId,
    kind: "undo",
    at,
    data: { targetActionId: input.actionId },
  });
  return { actionId: input.actionId, undone: true };
}
