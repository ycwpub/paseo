import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";
import type { LarkDeliveryTarget } from "./lark-transport-types.js";

export interface LarkDispatchSource {
  /** Frozen reporter principal, e.g. a trusted union id or app+open id. */
  principal: string;
  /** Frozen source session this dispatch originated from. */
  sessionId: string;
  /** Frozen return address for routing the completion back. */
  returnAddress: string;
}

export interface LarkDispatchIntent {
  source: LarkDispatchSource;
  target: LarkDeliveryTarget;
  taskId: string;
}

export type LarkDispatchStatus =
  | "registered"
  | "delivered"
  | "accepted"
  | "completed"
  | "failed"
  | "cancelled";

export interface LarkDispatchResult {
  outcome: "completed" | "failed";
  reason?: string;
  detail?: string;
}

export interface LarkDispatchRecord {
  dispatchId: string;
  source: LarkDispatchSource;
  target: LarkDeliveryTarget;
  taskId: string;
  status: LarkDispatchStatus;
  capabilityExpiresAt: number;
  acceptanceTurnId: string | null;
  result: LarkDispatchResult | null;
  messageId: string | null;
  updatedAt: number;
}

const DispatchRecordSchema = z.object({
  dispatchId: z.string(),
  source: z.object({
    principal: z.string(),
    sessionId: z.string(),
    returnAddress: z.string(),
  }),
  target: z.object({
    botId: z.string(),
    appId: z.string(),
    chatId: z.string(),
    deliveryId: z.string(),
    sourceMessageId: z.string().optional(),
    sourceChatId: z.string().optional(),
  }),
  taskId: z.string(),
  status: z.enum(["registered", "delivered", "accepted", "completed", "failed", "cancelled"]),
  capabilityExpiresAt: z.number().finite().nonnegative(),
  acceptanceTurnId: z.string().nullable(),
  result: z
    .object({
      outcome: z.enum(["completed", "failed"]),
      reason: z.string().optional(),
      detail: z.string().optional(),
    })
    .nullable(),
  messageId: z.string().nullable(),
  updatedAt: z.number().finite().nonnegative().optional(),
});
const StoreSchema = z.object({
  version: z.literal(1),
  records: z.array(DispatchRecordSchema).max(5000),
});

const TERMINAL: ReadonlySet<LarkDispatchStatus> = new Set(["completed", "failed", "cancelled"]);

/** Host-issued signed capability binding a dispatch to a reporter principal with an expiry. */
export function createDispatchCapability(
  secret: string,
  dispatchId: string,
  principal: string,
  expiresAt: number,
): string {
  const payload = Buffer.from(
    JSON.stringify({ d: dispatchId, p: principal, exp: expiresAt }),
    "utf8",
  ).toString("base64url");
  return `${payload}.${sign(secret, payload)}`;
}

/** Constant-time verification of a host-issued dispatch capability. */
export function verifyDispatchCapability(
  secret: string,
  token: string,
  dispatchId: string,
  principal: string,
  now: number,
): boolean {
  const separator = token.indexOf(".");
  if (separator <= 0 || separator === token.length - 1) return false;
  const payload = token.slice(0, separator);
  const signature = token.slice(separator + 1);
  const expected = sign(secret, payload);
  const left = Buffer.from(signature, "utf8");
  const right = Buffer.from(expected, "utf8");
  if (left.length !== right.length || !timingSafeEqual(left, right)) return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    return false;
  }
  const value = parsed as { d?: unknown; p?: unknown; exp?: unknown };
  return (
    typeof value.d === "string" &&
    typeof value.p === "string" &&
    typeof value.exp === "number" &&
    value.d === dispatchId &&
    value.p === principal &&
    value.exp >= now
  );
}

function sign(secret: string, message: string): string {
  return createHmac("sha256", secret).update(message).digest("base64url");
}

/** One daemon owner per private ledger. Durable dispatch intent, acceptance, and result. */
export class LarkDispatchService {
  private readonly records = new Map<string, LarkDispatchRecord>();
  private readonly delivering = new Map<string, Promise<LarkDispatchRecord>>();
  private readonly secret: string;
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly ttlMs: number;
  private readonly retentionMs: number;
  private readonly maxEntries: number;

  constructor(options: {
    filePath: string;
    secretPath: string;
    now?: () => number;
    ttlMs?: number;
    retentionMs?: number;
    maxEntries?: number;
  }) {
    this.filePath = options.filePath;
    this.now = options.now ?? Date.now;
    this.ttlMs = z
      .number()
      .positive()
      .finite()
      .parse(options.ttlMs ?? 7 * 86400_000);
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
    if (!existsSync(options.secretPath)) {
      writePrivateFileAtomicSync(options.secretPath, randomBytes(32).toString("hex"));
    }
    ensurePrivateFile(options.secretPath);
    this.secret = readFileSync(options.secretPath, "utf8");
    if (existsSync(this.filePath)) {
      ensurePrivateFile(this.filePath);
      const stored = StoreSchema.parse(JSON.parse(readFileSync(this.filePath, "utf8")));
      for (const record of stored.records) {
        this.records.set(record.dispatchId, {
          ...record,
          updatedAt: record.updatedAt ?? this.now(),
        });
      }
      this.prune();
      this.persist();
    }
  }

  register(intent: LarkDispatchIntent): {
    dispatchId: string;
    capability: string;
    record: LarkDispatchRecord;
  } {
    this.prune();
    if (this.records.size >= this.maxEntries) throw new Error("Lark dispatch limit reached");
    const dispatchId = randomUUID();
    const capabilityExpiresAt = this.now() + this.ttlMs;
    const record: LarkDispatchRecord = {
      dispatchId,
      source: { ...intent.source },
      target: { ...intent.target },
      taskId: intent.taskId,
      status: "registered",
      capabilityExpiresAt,
      acceptanceTurnId: null,
      result: null,
      messageId: null,
      updatedAt: this.now(),
    };
    this.records.set(dispatchId, record);
    this.persist();
    return {
      dispatchId,
      capability: createDispatchCapability(
        this.secret,
        dispatchId,
        intent.source.principal,
        capabilityExpiresAt,
      ),
      record: { ...record },
    };
  }

  async deliver(
    dispatchId: string,
    send: () => Promise<{ messageId: string | null }>,
  ): Promise<LarkDispatchRecord> {
    this.prune();
    const record = this.requireActive(dispatchId, "deliver");
    if (record.messageId) return { ...record };
    const current = this.delivering.get(dispatchId);
    if (current) return current;
    const task = (async () => {
      const result = await send();
      if (result.messageId == null) throw new Error("Lark dispatch delivery is missing message_id");
      record.messageId = result.messageId;
      // A concurrent cancel/completion must not be resurrected by a late receipt.
      if (!TERMINAL.has(record.status)) record.status = "delivered";
      record.updatedAt = this.now();
      this.persist();
      return { ...record };
    })();
    this.delivering.set(dispatchId, task);
    void task
      .finally(() => {
        this.delivering.delete(dispatchId);
      })
      .catch(() => {});
    return task;
  }

  accept(dispatchId: string, capability: string, acceptanceTurnId: string): LarkDispatchRecord {
    this.prune();
    const record = this.requireActive(dispatchId, "accept");
    if (record.status !== "delivered") throw new Error("Lark dispatch has not been delivered");
    this.assertCapability(record, capability);
    record.status = "accepted";
    record.acceptanceTurnId = acceptanceTurnId;
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  complete(dispatchId: string, capability: string, result: LarkDispatchResult): LarkDispatchRecord {
    this.prune();
    const record = this.requireActive(dispatchId, "complete");
    if (record.status !== "accepted") throw new Error("Lark dispatch has not been accepted");
    this.assertCapability(record, capability);
    record.status = result.outcome === "failed" ? "failed" : "completed";
    record.result = { ...result };
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  cancel(dispatchId: string): LarkDispatchRecord {
    this.prune();
    const record = this.records.get(dispatchId);
    if (!record) throw new Error("Lark dispatch not found");
    if (record.status === "cancelled") return { ...record };
    if (TERMINAL.has(record.status)) return { ...record };
    record.status = "cancelled";
    record.updatedAt = this.now();
    this.persist();
    return { ...record };
  }

  get(dispatchId: string): LarkDispatchRecord | null {
    this.prune();
    const record = this.records.get(dispatchId);
    return record ? { ...record } : null;
  }

  /** 当前非终态（active）派单，按更新时间倒序；供 CLI/查询出口只读使用。 */
  listActive(): LarkDispatchRecord[] {
    this.prune();
    const records = [...this.records.values()].sort((a, b) => b.updatedAt - a.updatedAt);
    const active: LarkDispatchRecord[] = [];
    for (const record of records) {
      if (!TERMINAL.has(record.status)) active.push({ ...record });
    }
    return active;
  }

  private requireActive(dispatchId: string, action: string): LarkDispatchRecord {
    const record = this.records.get(dispatchId);
    if (!record) throw new Error(`Lark dispatch not found for ${action}`);
    if (TERMINAL.has(record.status)) throw new Error(`Lark dispatch already ${record.status}`);
    return record;
  }

  private assertCapability(record: LarkDispatchRecord, capability: string): void {
    if (
      !verifyDispatchCapability(
        this.secret,
        capability,
        record.dispatchId,
        record.source.principal,
        this.now(),
      )
    ) {
      throw new Error("Lark dispatch capability expired or invalid");
    }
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
      if (!TERMINAL.has(record.status)) continue;
      if (this.delivering.has(id)) continue;
      if (record.updatedAt <= cutoff) {
        this.records.delete(id);
        changed = true;
      }
    }
    if (changed) this.persist();
  }
}
