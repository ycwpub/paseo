import { z } from "zod";
import {
  InboxContextSchema,
  InboxFolderSchema,
  InboxRuleSchema,
  InboxUpdateSchema,
  type InboxContext,
  type InboxRule,
  type InboxUpdate,
} from "@getpaseo/protocol/personal-inbox";
import type { WriteSql } from "../database/index.js";
import { InboxError, record, requireItem, saveItem, saveSettings, settings } from "./store.js";
import { ruleClassification } from "./classification.js";
import { snapshot } from "./snapshots.js";

export function configureRules(
  sql: WriteSql,
  input: InboxContext & { rules: InboxRule[] },
  actionId: string,
  at: number,
) {
  const parsed = InboxContextSchema.extend({ rules: z.array(InboxRuleSchema).max(1000) }).parse(
    input,
  );
  const previous = settings(sql, parsed);
  if (new Set(parsed.rules.map((rule) => rule.id)).size !== parsed.rules.length)
    throw new InboxError("DUPLICATE_RULE", "Rule IDs must be unique");
  saveSettings(sql, parsed, { ...previous, rules: parsed.rules, revision: previous.revision + 1 });
  record(sql, parsed, { actionId, kind: "rules", at, data: { rules: parsed.rules } });
}

export function createFolder(
  sql: WriteSql,
  input: InboxContext & { id: string; name: string },
  actionId: string,
  at: number,
) {
  const context = InboxContextSchema.parse(input);
  const folder = InboxFolderSchema.parse(input);
  const previous = settings(sql, context);
  if (previous.folders.some((existing) => existing.id === folder.id))
    throw new InboxError("FOLDER_EXISTS", "Folder already exists");
  saveSettings(sql, context, {
    ...previous,
    folders: [...previous.folders, folder],
    revision: previous.revision + 1,
  });
  record(sql, context, { actionId, kind: "folder", at, data: folder });
  return folder;
}

export function updateItem(sql: WriteSql, input: InboxUpdate, actionId: string, at: number) {
  const parsed = InboxUpdateSchema.parse(input);
  const item = requireItem(sql, parsed);
  const before = snapshot(item);
  if (
    parsed.folderId &&
    !settings(sql, parsed).folders.some((folder) => folder.id === parsed.folderId)
  )
    throw new InboxError("FOLDER_NOT_FOUND", "Folder not found in this scope");
  if (parsed.tier !== undefined) {
    if (item.classification.by !== "manual") item.automaticClassification = item.classification;
    item.manualTier = parsed.tier;
    if (parsed.tier !== null) {
      item.tier = parsed.tier;
      item.classification = { tier: parsed.tier, by: "manual", reason: "manual override" };
    } else {
      item.classification =
        ruleClassification(item, settings(sql, parsed)) ??
        (item.automaticClassification?.by === "ai"
          ? item.automaticClassification
          : { tier: "fyi", by: "default", reason: "manual override cleared" });
      item.tier = item.classification.tier;
    }
  }
  if (parsed.folderId !== undefined) item.folderId = parsed.folderId;
  if (parsed.muted !== undefined) item.muted = parsed.muted;
  item.revision++;
  saveItem(sql, item);
  record(sql, parsed, {
    actionId,
    kind: "update",
    at,
    data: { key: item.key, version: item.version, snapshots: [before] },
  });
  return item;
}
