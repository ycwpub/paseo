import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  CreateSubscriptionSchema,
  SubscriptionSchema,
  SubscriptionItemSchema,
  SubscriptionRecipeSchema,
  RecipePathSchema,
  MediaMutationSchema,
  SetSubscriptionItemStateSchema,
  type Subscription,
  type SubscriptionItem,
  type SubscriptionRecipe,
} from "@getpaseo/protocol/personal-media";
import {
  MediaError,
  PersonalMediaStore,
  bounded,
  digest,
  encode,
  readEntity,
  type PayloadRow,
} from "./store.js";
import { effect, completedEffect } from "./effects.js";

export interface SubscriptionPorts {
  catalog(): { name: string; readonly: boolean; input: z.ZodType }[];
  runTool(input: {
    ownerId: string;
    tool: string;
    args: Record<string, unknown>;
    key: string;
  }): Promise<unknown>;
  deliver(input: {
    ownerId: string;
    sourceId: string;
    item: SubscriptionItem;
    key: string;
    destination?: "inbox" | "kb";
    subscriptionId?: string;
    groupBy?: "thing" | "thread" | "source";
    groupKey?: string;
  }): Promise<{ receiptId: string }>;
}
const unsafe = new Set(["__proto__", "prototype", "constructor"]);
function pathParts(raw: string): string[] {
  RecipePathSchema.parse(raw);
  const parts = raw.slice(1).match(/[A-Za-z_][A-Za-z0-9_-]*|\d+/g) ?? [];
  if (parts.some((p) => unsafe.has(p))) throw new MediaError("UNSAFE_PATH");
  return parts;
}
function at(value: unknown, path?: string): unknown {
  if (!path) return undefined;
  for (const key of pathParts(path)) {
    if (value === null || typeof value !== "object" || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}
function groupKey(sub: Subscription, item: SubscriptionItem) {
  const groupBy = sub.groupBy ?? sub.recipe?.groupBy ?? "thing";
  let value = item.thingId ?? item.id;
  if (groupBy === "thread") value = item.threadId ?? item.id;
  if (groupBy === "source") value = item.sourceId ?? sub.sourceId;
  return { groupBy, key: digest([groupBy, value]) };
}
export class SubscriptionService {
  constructor(
    readonly store: PersonalMediaStore,
    readonly ports: SubscriptionPorts,
  ) {}
  private validateRecipe(raw: SubscriptionRecipe): SubscriptionRecipe {
    const recipe = SubscriptionRecipeSchema.parse(raw);
    if (Buffer.byteLength(encode(recipe.args)) > 65536) throw new MediaError("ARGS_TOO_LARGE");
    for (const path of [recipe.itemsPath, recipe.nextCursorPath, ...Object.values(recipe.fields)])
      if (path) pathParts(path);
    for (const key of [recipe.cursorArg, recipe.sinceArg, ...Object.keys(recipe.args)])
      if (key && unsafe.has(key)) throw new MediaError("UNSAFE_PATH");
    if (recipe.cursorArg && recipe.cursorArg === recipe.sinceArg)
      throw new MediaError("ARG_CONFLICT");
    const tool = this.ports.catalog().find((t) => t.name === recipe.tool);
    if (!tool?.readonly) throw new MediaError("READ_ONLY_TOOL_REQUIRED");
    const args = {
      ...recipe.args,
      ...(recipe.cursorArg ? { [recipe.cursorArg]: "test-cursor" } : {}),
      ...(recipe.sinceArg ? { [recipe.sinceArg]: this.store.now() } : {}),
    };
    tool.input.parse(args);
    return recipe;
  }
  create(raw: z.input<typeof CreateSubscriptionSchema>): Subscription {
    const input = CreateSubscriptionSchema.parse(raw);
    if (input.recipe) this.validateRecipe(input.recipe);
    return this.store.create(
      "subscription",
      SubscriptionSchema.parse({
        ...input,
        revision: 1,
        deleted: false,
        updatedAt: this.store.now(),
        health: "idle",
        failures: 0,
        nextAt: this.store.now(),
        sinceAt: this.store.now(),
        seenCursors: [],
        pages: 0,
      }),
    );
  }
  get(ownerId: string, id: string): Subscription {
    return this.store.get("subscription", ownerId, id);
  }
  list(input: { ownerId: string; limit?: number; offset?: number }): Subscription[] {
    return this.store.list("subscription", input);
  }
  update(
    raw: z.input<typeof CreateSubscriptionSchema> & { expectedRevision: number },
  ): Subscription {
    const input = CreateSubscriptionSchema.parse(raw);
    if (input.recipe) this.validateRecipe(input.recipe);
    return this.store.mutate<Subscription>("subscription", raw, (old) => {
      if (old.sourceId !== input.sourceId) throw new MediaError("SOURCE_IMMUTABLE");
      return {
        ...old,
        ...input,
        recipe: input.recipe,
        intervalMs: input.intervalMs,
        health: "idle",
        cursor: undefined,
        seenCursors: [],
        pages: 0,
        runId: undefined,
        cycleStartedAt: undefined,
        failures: 0,
        error: undefined,
        nextAt: this.store.now(),
      };
    });
  }
  private updateState(sub: Subscription, change: Partial<Subscription>) {
    return this.store.mutate<Subscription>(
      "subscription",
      { ownerId: sub.ownerId, id: sub.id, expectedRevision: sub.revision },
      (s) => SubscriptionSchema.parse({ ...s, ...change }),
    );
  }
  private insert(ownerId: string, id: string, items: SubscriptionItem[]) {
    this.store.database.write((sql) => {
      for (const item of items) {
        const { read: _read, settled: _settled, ...content } = item;
        const signature = digest(content);
        const prior = sql.get<PayloadRow>(
          "SELECT payload FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND id=?",
          ownerId,
          id,
          item.id,
        );
        const old = prior ? SubscriptionItemSchema.parse(JSON.parse(prior.payload)) : undefined;
        if (
          old &&
          ["sourceId", "sourceItemId", "threadId", "thingId"].some(
            (key) =>
              (old as Record<string, unknown>)[key] !== (item as Record<string, unknown>)[key],
          )
        )
          throw new MediaError("ITEM_IDENTITY_CONFLICT");
        const payload = {
          ...item,
          ...(old?.read !== undefined ? { read: old.read } : {}),
          ...(old?.settled !== undefined ? { settled: old.settled } : {}),
        };
        sql.run(
          "INSERT INTO personal_media_items(owner_id,subscription_id,id,signature,payload) VALUES(?,?,?,?,?) ON CONFLICT(owner_id,subscription_id,id) DO UPDATE SET signature=excluded.signature,payload=excluded.payload,delivery='pending' WHERE personal_media_items.signature<>excluded.signature",
          ownerId,
          id,
          item.id,
          signature,
          encode(payload),
        );
        const sub = readEntity<Subscription>(sql, "subscription", ownerId, id);
        for (const destination of ["inbox", "kb"] as const)
          if (sub.destinations?.[destination])
            sql.run(
              "INSERT OR IGNORE INTO personal_media_destinations(owner_id,subscription_id,item_id,signature,destination) VALUES(?,?,?,?,?)",
              ownerId,
              id,
              item.id,
              signature,
              destination,
            );
      }
    });
  }
  private page(
    raw: unknown,
    recipe: SubscriptionRecipe,
    ownerId: string,
    subscriptionId: string,
  ): { items: SubscriptionItem[]; next?: string } {
    encode(raw);
    const selected = at(raw, recipe.itemsPath);
    const values = recipe.mode === "snapshot" ? [selected] : selected;
    if (!Array.isArray(values) || values.length > 100) throw new MediaError("BAD_PAGE");
    const items = values.map((value) => {
      if (recipe.fields.id && at(value, recipe.fields.id) === undefined)
        throw new MediaError("BAD_ITEM_ID");
      if (recipe.fields.time && at(value, recipe.fields.time) === undefined)
        throw new MediaError("BAD_ITEM_TIME");
      const title = at(value, recipe.fields.title),
        body = at(value, recipe.fields.body) ?? "",
        sourceTime = at(value, recipe.fields.time),
        attachments = at(value, recipe.fields.attachments) ?? [];
      const id = z
        .string()
        .min(1)
        .max(200)
        .parse(at(value, recipe.fields.id) ?? digest([title, body, sourceTime, attachments]));
      const previous =
        sourceTime === undefined
          ? this.store.database.read((sql) =>
              sql.get<PayloadRow>(
                "SELECT payload FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND id=?",
                ownerId,
                subscriptionId,
                id,
              ),
            )
          : undefined;
      const time =
        sourceTime ??
        (previous
          ? SubscriptionItemSchema.parse(JSON.parse(previous.payload)).time
          : this.store.now());
      return SubscriptionItemSchema.parse({
        id,
        title,
        body,
        time,
        attachments,
        ...Object.fromEntries(
          ["sourceId", "sourceItemId", "threadId", "thingId", "read", "settled"].map((key) => [
            key,
            at(value, recipe.fields[key as keyof typeof recipe.fields]),
          ]),
        ),
      });
    });
    if (new Set(items.map((i) => i.id)).size !== items.length)
      throw new MediaError("DUPLICATE_ITEM");
    const cursor = at(raw, recipe.nextCursorPath);
    const next =
      cursor === undefined || cursor === null || cursor === ""
        ? undefined
        : z.string().min(1).max(2000).parse(cursor);
    return { items, next };
  }
  async poll(ownerId: string, id: string): Promise<Subscription> {
    const claimed = this.store.database.write((sql) => {
      const sub = readEntity<Subscription>(sql, "subscription", ownerId, id);
      if (sub.mode !== "poll") throw new MediaError("INVALID_MODE");
      if (
        !sub.enabled ||
        sub.health === "running" ||
        sub.health === "needs_recipe" ||
        Date.parse(sub.nextAt) > Date.parse(this.store.now())
      )
        return { sub, claim: false };
      return {
        sub: this.updateState(sub, {
          health: "running",
          runId: randomUUID(),
          cycleStartedAt: sub.cycleStartedAt ?? this.store.now(),
        }),
        claim: true,
      };
    });
    const sub = claimed.sub;
    if (!claimed.claim) return sub;
    try {
      const recipe = this.validateRecipe(sub.recipe!);
      const args = {
        ...recipe.args,
        ...(sub.cursor && recipe.cursorArg ? { [recipe.cursorArg]: sub.cursor } : {}),
        ...(recipe.sinceArg ? { [recipe.sinceArg]: sub.sinceAt } : {}),
      };
      const tool = this.ports.catalog().find((t) => t.name === recipe.tool)!;
      tool.input.parse(args);
      const response = await this.ports.runTool({
        ownerId,
        tool: recipe.tool,
        args,
        key: `poll:${digest([ownerId, id, sub.runId])}`,
      });
      const page = this.page(response, recipe, ownerId, id);
      if (
        page.next &&
        (page.next === sub.cursor || sub.seenCursors.includes(page.next) || sub.pages >= 99)
      )
        throw new MediaError("CURSOR_CYCLE");
      return this.store.database.write((sql) => {
        const current = readEntity<Subscription>(sql, "subscription", ownerId, id);
        if (current.revision !== sub.revision || current.runId !== sub.runId || !current.enabled)
          throw new MediaError("REVISION_CONFLICT");
        this.insert(ownerId, id, page.items);
        return this.updateState(current, {
          health: "healthy",
          failures: 0,
          error: undefined,
          cursor: page.next,
          seenCursors: page.next ? [...sub.seenCursors, page.next] : [],
          pages: page.next ? sub.pages + 1 : 0,
          sinceAt: page.next ? sub.sinceAt : sub.cycleStartedAt!,
          cycleStartedAt: page.next ? sub.cycleStartedAt : undefined,
          nextAt: page.next
            ? this.store.now()
            : new Date(Date.parse(this.store.now()) + sub.intervalMs!).toISOString(),
          lastSuccessAt: this.store.now(),
          runId: undefined,
        });
      });
    } catch (error) {
      const current = this.get(ownerId, id);
      if (current.revision !== sub.revision) throw new MediaError("REVISION_CONFLICT");
      const needsRecipe =
        error instanceof MediaError &&
        ["CURSOR_CYCLE", "READ_ONLY_TOOL_REQUIRED", "UNSAFE_PATH", "ARG_CONFLICT"].includes(
          error.code,
        );
      return this.updateState(current, {
        health: needsRecipe ? "needs_recipe" : "backoff",
        failures: current.failures + 1,
        runId: undefined,
        error: String(error instanceof Error ? error.message : error).slice(0, 2000),
        nextAt: new Date(
          Date.parse(this.store.now()) +
            Math.min(
              86400000,
              Math.max(1000, sub.intervalMs!) * 2 ** Math.min(current.failures + 1, 10),
            ),
        ).toISOString(),
      });
    }
  }
  recover(raw: z.input<typeof MediaMutationSchema>) {
    return this.recoverPoll(raw);
  }
  push(raw: { ownerId: string; id: string; key: string; items: SubscriptionItem[] }) {
    const input = z
      .object({
        ownerId: z.string().min(1).max(200),
        id: z.string().min(1).max(200),
        key: z.string().min(1).max(200),
        items: z.array(SubscriptionItemSchema).max(100),
      })
      .parse(raw);
    encode(input);
    const sub = this.get(input.ownerId, input.id);
    if (sub.mode !== "push" || !sub.enabled) throw new MediaError("INVALID_MODE");
    return this.store.replay(
      input.ownerId,
      `subscription.push:${input.id}`,
      input.key,
      input,
      () => {
        this.insert(input.ownerId, input.id, input.items);
        return this.updateState(this.get(input.ownerId, input.id), {
          health: "healthy",
          failures: 0,
          lastSuccessAt: this.store.now(),
        });
      },
    );
  }
  items(ownerId: string, id: string, limit = 100, offset = 0): SubscriptionItem[] {
    this.get(ownerId, id);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
      throw new MediaError("BAD_OFFSET");
    return this.store.database.read((sql) =>
      sql
        .all<PayloadRow>(
          "SELECT payload FROM personal_media_items WHERE owner_id=? AND subscription_id=? ORDER BY julianday(json_extract(payload,'$.time')) DESC,id LIMIT ? OFFSET ?",
          ownerId,
          id,
          bounded(limit),
          offset,
        )
        .map((r) => SubscriptionItemSchema.parse(JSON.parse(r.payload))),
    );
  }
  recoverPoll(raw: z.input<typeof MediaMutationSchema>): Subscription {
    return this.store.mutate<Subscription>("subscription", raw, (s) => {
      if (s.mode !== "poll" || s.health !== "running") throw new MediaError("INVALID_STATE");
      return {
        ...s,
        health: "backoff",
        runId: undefined,
        nextAt: this.store.now(),
        error: "Abandoned read-only poll recovered; late results are rejected",
      };
    });
  }
  setItemState(raw: z.input<typeof SetSubscriptionItemStateSchema>): SubscriptionItem {
    const input = SetSubscriptionItemStateSchema.parse(raw);
    return this.store.database.write((sql) => {
      readEntity<Subscription>(sql, "subscription", input.ownerId, input.id);
      const row = sql.get<{ signature: string; payload: string }>(
        "SELECT signature,payload FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND id=?",
        input.ownerId,
        input.id,
        input.itemId,
      );
      if (!row) throw new MediaError("NOT_FOUND");
      if (row.signature !== input.signature) throw new MediaError("REVISION_CONFLICT");
      const item = SubscriptionItemSchema.parse({
        ...JSON.parse(row.payload),
        ...(input.read !== undefined ? { read: input.read } : {}),
        ...(input.settled !== undefined ? { settled: input.settled } : {}),
      });
      sql.run(
        "UPDATE personal_media_items SET payload=? WHERE owner_id=? AND subscription_id=? AND id=?",
        encode(item),
        input.ownerId,
        input.id,
        input.itemId,
      );
      return item;
    });
  }
  groups(ownerId: string, id: string, limit = 100, offset = 0) {
    const sub = this.get(ownerId, id);
    const groups = new Map<string, SubscriptionItem[]>();
    for (const item of this.items(ownerId, id, limit, offset)) {
      const { key } = groupKey(sub, item);
      groups.set(key, [...(groups.get(key) ?? []), item]);
    }
    return [...groups].map(([key, items]) => ({ key, items }));
  }
  destinationHealth(ownerId: string, id: string, limit = 100, offset = 0) {
    this.get(ownerId, id);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
      throw new MediaError("BAD_OFFSET");
    return this.store.database.read((sql) =>
      sql
        .all<{
          id: string;
          signature: string;
          destination: "inbox" | "kb";
          status: "pending" | "claiming" | "done" | "unknown";
          receiptId?: string;
        }>(
          "SELECT d.item_id AS id,d.signature,d.destination,d.status,d.receipt_id AS receiptId FROM personal_media_destinations d JOIN personal_media_items i ON i.owner_id=d.owner_id AND i.subscription_id=d.subscription_id AND i.id=d.item_id AND i.signature=d.signature WHERE d.owner_id=? AND d.subscription_id=? ORDER BY d.item_id,d.destination LIMIT ? OFFSET ?",
          ownerId,
          id,
          bounded(limit),
          offset,
        )
        .map((row) => ({
          id: row.id,
          signature: row.signature,
          destination: row.destination,
          status: row.status,
          receiptId: row.receiptId ?? undefined,
        })),
    );
  }
  private async deliverDestinations(sub: Subscription, limit: number) {
    const { ownerId, id } = sub;
    this.store.database.write((sql) => {
      for (const destination of ["inbox", "kb"] as const)
        if (sub.destinations?.[destination])
          sql.run(
            "INSERT OR IGNORE INTO personal_media_destinations(owner_id,subscription_id,item_id,signature,destination) SELECT owner_id,subscription_id,id,signature,? FROM personal_media_items WHERE owner_id=? AND subscription_id=?",
            destination,
            ownerId,
            id,
          );
    });
    const rows = this.store.database.read((sql) =>
      sql.all<{ id: string; signature: string; destination: "inbox" | "kb"; payload: string }>(
        "SELECT d.item_id AS id,d.signature,d.destination,i.payload FROM personal_media_destinations d JOIN personal_media_items i ON i.owner_id=d.owner_id AND i.subscription_id=d.subscription_id AND i.id=d.item_id AND i.signature=d.signature WHERE d.owner_id=? AND d.subscription_id=? AND d.status='pending' AND ((d.destination='inbox' AND ?=1) OR (d.destination='kb' AND ?=1)) ORDER BY d.item_id,d.destination LIMIT ?",
        ownerId,
        id,
        Number(sub.destinations?.inbox),
        Number(sub.destinations?.kb),
        limit,
      ),
    );
    const results: { id: string; status: "done" | "unknown" }[] = [];
    for (const row of rows) {
      if (!sub.destinations?.[row.destination]) continue;
      const item = SubscriptionItemSchema.parse(JSON.parse(row.payload));
      const { groupBy, key: destinationGroupKey } = groupKey(sub, item);
      const check = () => {
        const current = this.get(ownerId, id);
        const currentItem = this.store.database.read((sql) =>
          sql.get<{ signature: string }>(
            "SELECT signature FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND id=?",
            ownerId,
            id,
            row.id,
          ),
        );
        if (
          !current.enabled ||
          current.revision !== sub.revision ||
          !current.destinations?.[row.destination] ||
          currentItem?.signature !== row.signature
        )
          throw new MediaError("REVISION_CONFLICT");
      };
      const claimed = this.store.database.write((sql) => {
        check();
        return sql.run(
          "UPDATE personal_media_destinations SET status='claiming' WHERE owner_id=? AND subscription_id=? AND item_id=? AND signature=? AND destination=? AND status='pending'",
          ownerId,
          id,
          row.id,
          row.signature,
          row.destination,
        ).changes;
      });
      if (!claimed) continue;
      const key = `subscription-destination:${digest([ownerId, id, row.id, row.signature, row.destination])}`;
      let status: "done" | "unknown" = "done",
        receiptId: string | undefined;
      try {
        const response = await effect(
          this.store,
          ownerId,
          "subscription.destination",
          key,
          { signature: row.signature, destination: row.destination },
          () =>
            this.ports.deliver({
              ownerId,
              sourceId: item.sourceId ?? sub.sourceId,
              item,
              destination: row.destination,
              subscriptionId: id,
              groupBy,
              groupKey: destinationGroupKey,
              key,
            }),
          check,
        );
        receiptId = response.receiptId;
      } catch {
        status = "unknown";
      }
      this.store.database.write((sql) =>
        sql.run(
          "UPDATE personal_media_destinations SET status=?,receipt_id=? WHERE owner_id=? AND subscription_id=? AND item_id=? AND signature=? AND destination=?",
          status,
          receiptId ?? null,
          ownerId,
          id,
          row.id,
          row.signature,
          row.destination,
        ),
      );
      results.push({ id: row.id, status });
    }
    return results;
  }
  deliveryHealth(ownerId: string, id: string, limit = 100, offset = 0) {
    this.get(ownerId, id);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000)
      throw new MediaError("BAD_OFFSET");
    return this.store.database.read((sql) =>
      sql
        .all<{ id: string; signature: string; delivery: string }>(
          "SELECT id,signature,delivery FROM personal_media_items WHERE owner_id=? AND subscription_id=? ORDER BY id LIMIT ? OFFSET ?",
          ownerId,
          id,
          bounded(limit),
          offset,
        )
        .map((row) => ({
          id: row.id,
          signature: row.signature,
          status: row.delivery,
        })),
    );
  }
  reconcileDeliveries(ownerId: string, id: string, limit = 100): number {
    const sub = this.get(ownerId, id);
    if (sub.destinations)
      return this.store.database.write((sql) => {
        const rows = sql.all<{ id: string; signature: string; destination: "inbox" | "kb" }>(
          "SELECT d.item_id AS id,d.signature,d.destination FROM personal_media_destinations d JOIN personal_media_items i ON i.owner_id=d.owner_id AND i.subscription_id=d.subscription_id AND i.id=d.item_id AND i.signature=d.signature WHERE d.owner_id=? AND d.subscription_id=? AND d.status IN ('claiming','unknown') ORDER BY d.item_id,d.destination LIMIT ?",
          ownerId,
          id,
          bounded(limit),
        );
        let count = 0;
        for (const row of rows) {
          const key = `subscription-destination:${digest([ownerId, id, row.id, row.signature, row.destination])}`;
          const result = completedEffect(
            this.store,
            ownerId,
            "subscription.destination",
            key,
            { signature: row.signature, destination: row.destination },
            z.object({ receiptId: z.string().min(1).max(200) }),
          );
          if (result)
            count += sql.run(
              "UPDATE personal_media_destinations SET status='done',receipt_id=? WHERE owner_id=? AND subscription_id=? AND item_id=? AND signature=? AND destination=?",
              result.receiptId,
              ownerId,
              id,
              row.id,
              row.signature,
              row.destination,
            ).changes;
        }
        return count;
      });
    return this.store.database.write((sql) => {
      const rows = sql.all<{ id: string; signature: string }>(
        "SELECT id,signature FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND delivery IN ('claiming','unknown') ORDER BY id LIMIT ?",
        ownerId,
        id,
        bounded(limit),
      );
      let count = 0;
      for (const row of rows) {
        const key = `subscription-delivery:${digest([ownerId, id, row.id, row.signature])}`;
        const result = completedEffect(
          this.store,
          ownerId,
          "subscription.delivery",
          key,
          { signature: row.signature },
          z.object({ receiptId: z.string().min(1).max(200) }),
        );
        if (result)
          count += sql.run(
            "UPDATE personal_media_items SET delivery='done' WHERE owner_id=? AND subscription_id=? AND id=? AND signature=?",
            ownerId,
            id,
            row.id,
            row.signature,
          ).changes;
      }
      return count;
    });
  }
  async deliver(
    ownerId: string,
    id: string,
    limit = 20,
  ): Promise<{ id: string; status: "done" | "unknown" }[]> {
    bounded(limit);
    const sub = this.get(ownerId, id);
    if (!sub.enabled) throw new MediaError("DISABLED");
    if (sub.destinations) return this.deliverDestinations(sub, limit);
    const rows = this.store.database.read((sql) =>
      sql.all<{ id: string; signature: string; payload: string }>(
        "SELECT id,signature,payload FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND delivery='pending' ORDER BY id LIMIT ?",
        ownerId,
        id,
        limit,
      ),
    );
    const results: { id: string; status: "done" | "unknown" }[] = [];
    for (const row of rows) {
      const claimed = this.store.database.write((sql) => {
        const current = readEntity<Subscription>(sql, "subscription", ownerId, id);
        if (!current.enabled || current.revision !== sub.revision)
          throw new MediaError("REVISION_CONFLICT");
        return (
          sql.run(
            "UPDATE personal_media_items SET delivery='claiming' WHERE owner_id=? AND subscription_id=? AND id=? AND signature=? AND delivery='pending'",
            ownerId,
            id,
            row.id,
            row.signature,
          ).changes > 0
        );
      });
      if (!claimed) continue;
      const key = `subscription-delivery:${digest([ownerId, id, row.id, row.signature])}`;
      const check = () => {
        const current = this.get(ownerId, id);
        const signature = this.store.database.read(
          (sql) =>
            sql.get<{ signature: string }>(
              "SELECT signature FROM personal_media_items WHERE owner_id=? AND subscription_id=? AND id=?",
              ownerId,
              id,
              row.id,
            )?.signature,
        );
        if (!current.enabled || current.revision !== sub.revision || signature !== row.signature)
          throw new MediaError("REVISION_CONFLICT");
      };
      let status: "done" | "unknown" = "done";
      try {
        await effect(
          this.store,
          ownerId,
          "subscription.delivery",
          key,
          { signature: row.signature },
          () =>
            this.ports.deliver({
              ownerId,
              sourceId:
                SubscriptionItemSchema.parse(JSON.parse(row.payload)).sourceId ?? sub.sourceId,
              item: SubscriptionItemSchema.parse(JSON.parse(row.payload)),
              key,
            }),
          check,
        );
      } catch {
        status = "unknown";
      }
      this.store.database.write((sql) => {
        sql.run(
          "UPDATE personal_media_items SET delivery=? WHERE owner_id=? AND subscription_id=? AND id=? AND signature=?",
          status,
          ownerId,
          id,
          row.id,
          row.signature,
        );
      });
      results.push({ id: row.id, status });
    }
    return results;
  }
  delete(raw: z.input<typeof MediaMutationSchema>) {
    return this.store.mutate<Subscription>("subscription", raw, (sub, sql) => {
      sql.run(
        "DELETE FROM personal_media_items WHERE owner_id=? AND subscription_id=?",
        sub.ownerId,
        sub.id,
      );
      sql.run(
        "DELETE FROM personal_media_destinations WHERE owner_id=? AND subscription_id=?",
        sub.ownerId,
        sub.id,
      );
      sql.run(
        "DELETE FROM personal_media_receipts WHERE owner_id=? AND kind=?",
        sub.ownerId,
        `subscription.push:${sub.id}`,
      );
      sql.run(
        "UPDATE personal_media_changes SET deleted=1,payload=? WHERE owner_id=? AND kind='subscription' AND entity_id=?",
        encode({
          ownerId: sub.ownerId,
          id: sub.id,
          revision: sub.revision + 1,
          deleted: true,
        }),
        sub.ownerId,
        sub.id,
      );
      return {
        ...sub,
        deleted: true,
        enabled: false,
        recipe: undefined,
        error: undefined,
        cursor: undefined,
        seenCursors: [],
        runId: undefined,
      };
    });
  }
}
