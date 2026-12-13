import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  InboxActionSchema,
  InboxJournalQuerySchema,
  InboxListSchema,
  InboxHistorySchema,
  InboxContextSchema,
  type InboxSend,
  type InboxTodoRequest,
  type InboxJournalQuery,
  type InboxBatch,
  type InboxContext,
  type InboxRule,
  type InboxUpdate,
  type InboxList,
  type InboxHistory,
  type InboxTargets,
  type InboxAction,
  type InboxDraft,
  type InboxFollowupRequest,
} from "@getpaseo/protocol/personal-inbox";
import type { DaemonDatabase } from "../database/index.js";
import {
  cursor,
  history,
  historyPage,
  journal,
  listItems,
  loadItem,
  record,
  saveItem,
  settings,
  version,
  type CursorContext,
} from "./store.js";
import { ingest } from "./ingest.js";
import { classify, INBOX_TRIAGE_REV, type InboxClassifier } from "./classification.js";
import { configureRules, createFolder, updateItem } from "./preferences.js";
import { batchDone, saveDraft, undo, merge } from "./actions.js";
import {
  convertToTodo,
  deliver,
  reconcileDelivery,
  type InboxDeliveryAdapter,
  type InboxTodoAdapter,
} from "./external.js";
import { externalOperation, todoLink, todoSources } from "./external-store.js";
import {
  getFollowup,
  listFollowups,
  reconcileFollowup,
  runFollowup,
  type InboxFollowupAdapter,
} from "./followup.js";
export type { InboxDeliveryAdapter, InboxDeliveryRequest, InboxTodoAdapter } from "./external.js";
export type { InboxFollowupAdapter, InboxFollowupTarget, FollowupResult } from "./followup.js";

export interface PersonalInboxOptions {
  database: DaemonDatabase;
  now: () => number;
  newId?: () => string;
  classifier?: InboxClassifier;
  todoAdapter?: InboxTodoAdapter;
  deliveryAdapter?: InboxDeliveryAdapter;
  followupAdapter?: InboxFollowupAdapter;
}
export class PersonalInboxService {
  constructor(private readonly options: PersonalInboxOptions) {}
  private newId() {
    return this.options.newId ? this.options.newId() : randomUUID();
  }

  async ingestBatch(input: InboxBatch) {
    return ingest({ ...this.options, newId: () => this.newId() }, input);
  }

  list(input: InboxList) {
    const context = InboxListSchema.parse(input);
    return this.options.database.read((sql) => listItems(sql, context));
  }
  listPage(input: InboxList) {
    const context = InboxListSchema.parse(input);
    const limit = context.limit ?? 100;
    const rows = this.options.database.read((sql) =>
      listItems(sql, { ...context, limit: limit + 1 }),
    );
    const items = rows.slice(0, limit);
    return { items, nextAfterKey: rows.length > limit ? items.at(-1)!.key : null };
  }
  getCursor(input: CursorContext) {
    const context = InboxContextSchema.extend({
      kind: z.string().min(1),
      account: z.string().min(1),
    }).parse(input);
    return this.options.database.read((sql) => cursor(sql, context));
  }
  history(input: InboxHistory) {
    const context = InboxHistorySchema.parse(input);
    return this.options.database.read((sql) => history(sql, context, context.key));
  }
  historyPage(input: InboxHistory) {
    const context = InboxHistorySchema.parse(input);
    return this.options.database.read((sql) => historyPage(sql, context));
  }
  getVersion(input: InboxContext & { key: string; version: string }) {
    const context = InboxContextSchema.extend({
      key: z.string().min(1),
      version: z.string().min(1),
    }).parse(input);
    return this.options.database.read((sql) => version(sql, context, context.key, context.version));
  }
  journal(input: InboxJournalQuery) {
    const context = InboxJournalQuerySchema.parse(input);
    return this.options.database.read((sql) => journal(sql, context));
  }
  getSettings(input: InboxContext) {
    const context = InboxContextSchema.parse(input);
    return this.options.database.read((sql) => settings(sql, context));
  }
  folders(input: InboxContext) {
    return this.getSettings(input).folders;
  }
  configureRules(input: InboxContext & { rules: InboxRule[] }) {
    return this.options.database.write((sql) =>
      configureRules(sql, input, this.newId(), this.options.now()),
    );
  }
  createFolder(input: InboxContext & { id: string; name: string }) {
    return this.options.database.write((sql) =>
      createFolder(sql, input, this.newId(), this.options.now()),
    );
  }
  updateItem(input: InboxUpdate) {
    return this.updateItemWithReceipt(input).item;
  }
  updateItemWithReceipt(input: InboxUpdate) {
    const actionId = this.newId();
    const item = this.options.database.write((sql) =>
      updateItem(sql, input, actionId, this.options.now()),
    );
    return { item, actionId };
  }
  get(input: InboxContext & { key: string }) {
    const context = InboxContextSchema.extend({ key: z.string().min(1) }).parse(input);
    return this.options.database.read((sql) => loadItem(sql, context, context.key));
  }
  saveDraft(input: InboxDraft) {
    return this.saveDraftWithReceipt(input).item;
  }
  saveDraftWithReceipt(input: InboxDraft) {
    const actionId = this.newId();
    const item = this.options.database.write((sql) =>
      saveDraft(sql, input, actionId, this.options.now()),
    );
    return { item, actionId };
  }
  batchDone(input: InboxTargets) {
    return this.options.database.write((sql) => batchDone(sql, input, this.options.now()));
  }
  undo(input: InboxAction) {
    return this.options.database.write((sql) => undo(sql, input, this.options.now()));
  }
  merge(input: InboxTargets) {
    return this.options.database.write((sql) => merge(sql, input, this.options.now()));
  }
  unmerge(input: InboxAction) {
    return this.options.database.write((sql) => undo(sql, input, this.options.now(), "merge"));
  }
  convertToTodo(input: InboxTodoRequest) {
    return convertToTodo({ ...this.options, newId: () => this.newId() }, input);
  }
  reply(input: InboxSend) {
    return deliver({ ...this.options, newId: () => this.newId() }, input, "reply");
  }
  forward(input: InboxSend) {
    return deliver({ ...this.options, newId: () => this.newId() }, input, "forward");
  }
  reconcileDelivery(input: InboxAction) {
    return reconcileDelivery({ ...this.options, newId: () => this.newId() }, input);
  }
  getOperation(input: InboxAction) {
    const context = InboxActionSchema.parse(input);
    return this.options.database.read((sql) => externalOperation(sql, context, context.actionId));
  }
  getTodoLink(input: InboxContext & { key: string }) {
    const context = InboxContextSchema.extend({ key: z.string().min(1) }).parse(input);
    return this.options.database.read((sql) => todoLink(sql, context, context.key));
  }
  todoSources(input: InboxContext & { todoId: string }) {
    const context = InboxContextSchema.extend({ todoId: z.string().min(1) }).parse(input);
    return this.options.database.read((sql) => todoSources(sql, context, context.todoId));
  }
  /** Re-sort open "needs_you" items tiered under an older criteria revision, once per stale item. */
  async retriage(input: InboxContext & { limit?: number }): Promise<{ retriaged: string[] }> {
    const context = InboxContextSchema.extend({
      limit: z.number().int().min(1).max(200).optional(),
    }).parse(input);
    const items = this.options.database.read((sql) =>
      listItems(sql, { ...context, tier: "needs_you", done: false, limit: context.limit ?? 100 }),
    );
    const stale = items.filter(
      (item) =>
        !item.mergedInto &&
        item.classification.by !== "manual" &&
        item.follow == null &&
        (item.classification.triageRev ?? 0) < INBOX_TRIAGE_REV,
    );
    const retriaged: string[] = [];
    for (const item of stale) {
      const event = this.options.database.read((sql) =>
        version(sql, context, item.key, item.version),
      );
      if (!event) continue;
      const policy = this.options.database.read((sql) => settings(sql, context));
      const classification = await classify({
        context,
        event,
        previous: item,
        settings: policy,
        classifier: this.options.classifier,
      });
      const saved = this.options.database.write((sql) => {
        const current = loadItem(sql, context, item.key);
        if (!current || current.version !== item.version || current.revision !== item.revision)
          return false;
        current.tier = classification.tier;
        current.classification = classification;
        current.automaticClassification =
          classification.by === "manual" ? null : classification;
        current.revision++;
        saveItem(sql, current);
        record(sql, context, {
          actionId: this.newId(),
          kind: "retriage",
          at: this.options.now(),
          data: { key: item.key, version: item.version, classification },
        });
        return true;
      });
      if (saved) retriaged.push(item.key);
    }
    return { retriaged };
  }
  /** Forward an open item to its existing waiting tasks/Agents and persist follow-up custody. */
  followup(input: InboxFollowupRequest) {
    return runFollowup({ ...this.options, newId: () => this.newId() }, input);
  }
  getFollowup(input: InboxContext & { followupId: string }) {
    const context = InboxContextSchema.extend({ followupId: z.string().min(1) }).parse(input);
    return this.options.database.read((sql) => getFollowup(sql, context, context.followupId));
  }
  followups(input: InboxContext & { key: string }) {
    const context = InboxContextSchema.extend({ key: z.string().min(1) }).parse(input);
    return this.options.database.read((sql) => listFollowups(sql, context, context.key));
  }
  reconcileFollowup(input: InboxAction) {
    return reconcileFollowup({ ...this.options, newId: () => this.newId() }, input);
  }
}
