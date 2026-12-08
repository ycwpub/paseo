import { existsSync, readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";

export interface LarkHandoffSource {
  botId: string;
  appId: string;
  chatId: string;
  messageId: string;
}

/** Frozen identity plus the cutoff conversation snapshot shown to the human operator. */
export interface LarkHandoffSnapshot {
  agentId: string;
  sessionId: string;
  invocationId: string;
  turnId: string;
  source: LarkHandoffSource;
  answerText: string;
}

export type LarkHandoffTarget = { kind: "oncall"; url: string } | { kind: "group"; chatId: string };

export type LarkHandoffStatus =
  | "prepared"
  | "confirmed"
  | "creating"
  | "created"
  | "transferred"
  | "failed"
  | "cancelled";

export type LarkHandoffPartialState = "restricted_merge" | "waiting_for_bot";

export interface LarkHandoffRecord {
  handoffId: string;
  snapshot: LarkHandoffSnapshot;
  target: LarkHandoffTarget;
  operatorId: string | null;
  status: LarkHandoffStatus;
  partial: LarkHandoffPartialState | null;
  externalId: string | null;
  updatedAt: number;
}

const SourceSchema = z.object({
  botId: z.string(),
  appId: z.string(),
  chatId: z.string(),
  messageId: z.string(),
});
const SnapshotSchema = z.object({
  agentId: z.string(),
  sessionId: z.string(),
  invocationId: z.string(),
  turnId: z.string(),
  source: SourceSchema,
  answerText: z.string(),
});
const TargetSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("oncall"), url: z.string() }),
  z.object({ kind: z.literal("group"), chatId: z.string() }),
]);
const RecordSchema = z.object({
  handoffId: z.string(),
  snapshot: SnapshotSchema,
  target: TargetSchema,
  operatorId: z.string().nullable(),
  status: z.enum([
    "prepared",
    "confirmed",
    "creating",
    "created",
    "transferred",
    "failed",
    "cancelled",
  ]),
  partial: z.enum(["restricted_merge", "waiting_for_bot"]).nullable(),
  externalId: z.string().nullable(),
  updatedAt: z.number().finite().nonnegative().optional(),
});
const StoreSchema = z.object({
  version: z.literal(1),
  records: z.array(RecordSchema).max(5000),
});

const TERMINAL: ReadonlySet<LarkHandoffStatus> = new Set(["transferred", "failed", "cancelled"]);

/** One daemon owner per private store. Durable Oncall/human handoff lifecycle. */
export class LarkHumanHandoffService {
  private readonly records = new Map<string, LarkHandoffRecord>();
  private readonly creating = new Map<string, Promise<LarkHandoffRecord>>();
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly retentionMs: number;
  private readonly maxEntries: number;

  constructor(options: {
    filePath: string;
    now?: () => number;
    retentionMs?: number;
    maxEntries?: number;
  }) {
    this.filePath = options.filePath;
    this.now = options.now ?? Date.now;
    this.retentionMs = z
      .number()
      .positive()
      .finite()
      .parse(options.retentionMs ?? 7 * 86400_000);
    this.maxEntries = z
      .number()
      .int()
      .min(1)
      .max(5000)
      .parse(options.maxEntries ?? 5000);
    if (existsSync(this.filePath)) {
      ensurePrivateFile(this.filePath);
      const stored = StoreSchema.parse(JSON.parse(readFileSync(this.filePath, "utf8")));
      for (const record of stored.records) {
        this.records.set(record.handoffId, {
          ...record,
          updatedAt: record.updatedAt ?? this.now(),
        });
      }
      this.prune();
      this.persist();
    }
  }

  /** Record the intent. A native entry URL counts only as preparation, not creation. */
  prepare(snapshot: LarkHandoffSnapshot, target: LarkHandoffTarget): LarkHandoffRecord {
    this.prune();
    if (this.records.size >= this.maxEntries) throw new Error("Lark handoff limit reached");
    const parsedSnapshot = SnapshotSchema.parse(snapshot);
    const parsedTarget = TargetSchema.parse(target);
    const record: LarkHandoffRecord = {
      handoffId: randomUUID(),
      snapshot: { ...parsedSnapshot, source: { ...parsedSnapshot.source } },
      target: { ...parsedTarget },
      operatorId: null,
      status: "prepared",
      partial: null,
      externalId: null,
      updatedAt: this.now(),
    };
    this.records.set(record.handoffId, record);
    this.persist();
    return { ...record };
  }

  confirm(handoffId: string, operatorId: string): LarkHandoffRecord {
    this.prune();
    const parsedOperatorId = z.string().min(1).parse(operatorId);
    const record = this.requireActive(handoffId, "confirm");
    if (record.status !== "prepared") throw new Error("Lark handoff is not prepared");
    record.operatorId = parsedOperatorId;
    record.status = "confirmed";
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  /** Create the ticket/group once. Unknown outcomes must reconcile before retrying. */
  async create(handoffId: string, create: () => Promise<string>): Promise<LarkHandoffRecord> {
    this.prune();
    const record = this.requireActive(handoffId, "create");
    if (record.status === "created" || record.status === "transferred") return { ...record };
    if (record.status === "creating")
      throw new Error("Lark handoff creation outcome unknown; reconcile first");
    if (record.status !== "confirmed") throw new Error("Lark handoff is not confirmed");
    const current = this.creating.get(handoffId);
    if (current) return current;
    const task = (async () => {
      record.status = "creating";
      record.updatedAt = this.now();
      this.persist();
      const externalId = await create();
      if (!externalId) throw new Error("Lark handoff creation is missing an external id");
      record.externalId = externalId;
      // A concurrent cancel/fail must not be resurrected by a late creation.
      if (!TERMINAL.has(record.status)) record.status = "created";
      record.updatedAt = this.now();
      this.persist();
      return { ...record };
    })();
    this.creating.set(handoffId, task);
    void task
      .finally(() => {
        this.creating.delete(handoffId);
      })
      .catch(() => {});
    return task;
  }

  /** Resolve an unknown creation without auto-recreating the ticket or group. */
  async reconcile(
    handoffId: string,
    resolve: () => Promise<string | null>,
  ): Promise<LarkHandoffRecord> {
    this.prune();
    const record = this.requireActive(handoffId, "reconcile");
    if (record.status !== "creating") throw new Error("Lark handoff has no unknown creation");
    const externalId = await resolve();
    if (externalId) {
      record.externalId = externalId;
      record.status = "created";
    } else {
      record.status = "confirmed";
    }
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  transfer(handoffId: string): LarkHandoffRecord {
    this.prune();
    const record = this.requireActive(handoffId, "transfer");
    if (record.status !== "created") throw new Error("Lark handoff has not been created");
    record.status = "transferred";
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  fail(handoffId: string): LarkHandoffRecord {
    this.prune();
    const record = this.requireActive(handoffId, "fail");
    record.status = "failed";
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  cancel(handoffId: string): LarkHandoffRecord {
    this.prune();
    const record = this.records.get(handoffId);
    if (!record) throw new Error("Lark handoff not found");
    if (record.status === "cancelled") return { ...record };
    if (TERMINAL.has(record.status)) return { ...record };
    record.status = "cancelled";
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  /** Mark a visible partial state; the original conversation keeps being tracked. */
  markPartial(handoffId: string, partial: LarkHandoffPartialState | null): LarkHandoffRecord {
    this.prune();
    const record = this.requireActive(handoffId, "markPartial");
    record.partial = partial;
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  get(handoffId: string): LarkHandoffRecord | null {
    this.prune();
    const record = this.records.get(handoffId);
    return record ? { ...record } : null;
  }

  list(): LarkHandoffRecord[] {
    this.prune();
    const result: LarkHandoffRecord[] = [];
    for (const record of this.records.values()) result.push({ ...record });
    return result;
  }

  private requireActive(handoffId: string, action: string): LarkHandoffRecord {
    const record = this.records.get(handoffId);
    if (!record) throw new Error(`Lark handoff not found for ${action}`);
    if (TERMINAL.has(record.status)) throw new Error(`Lark handoff already ${record.status}`);
    return record;
  }

  private persist(): void {
    writePrivateFileAtomicSync(
      this.filePath,
      JSON.stringify({ version: 1, records: [...this.records.values()] }),
    );
  }

  private prune(): void {
    const cutoff = this.now() - this.retentionMs;
    let changed = false;
    for (const [id, record] of this.records) {
      if (record.status === "creating") continue;
      if (this.creating.has(id)) continue;
      if (!TERMINAL.has(record.status)) continue;
      if (record.updatedAt <= cutoff) {
        this.records.delete(id);
        changed = true;
      }
    }
    if (changed) this.persist();
  }
}
