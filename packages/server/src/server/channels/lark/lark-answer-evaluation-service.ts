import { existsSync, readFileSync } from "node:fs";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";

export interface LarkAnswerSource {
  botId: string;
  appId: string;
  chatId: string;
  messageId: string;
}

export interface LarkAnswerDelivery {
  messageId: string;
  cardId: string | null;
  threadId: string | null;
}

/** Proactive attribution for scheduled notifications; never fabricates a received user message. */
export interface LarkAnswerSchedule {
  scheduleId: string;
  runId: string;
  agentId: string | null;
}

/** Neutral binding tying a delivered final answer to its invocation and evaluation carrier. */
export interface LarkAnswerBinding {
  agentId: string;
  sessionId: string;
  invocationId: string;
  turnId: string;
  source: LarkAnswerSource;
  delivery: LarkAnswerDelivery;
  carrierId: string;
  policySnapshot: Record<string, unknown>;
  schedule?: LarkAnswerSchedule;
}

export type LarkAnswerRating = "positive" | "progress" | "negative";

export interface LarkEvaluationCardDelivery {
  status: "sending" | "sent" | "failed" | "unknown" | "unavailable";
  deliveryId: string;
  messageId: string | null;
  expiresAt: number;
  updatedAt: number;
  errorCode: number | null;
}

export interface LarkAnswerEvaluationInput {
  /** Trusted operator identity from the official callback, never from a button value. */
  operatorId: string;
  rating: LarkAnswerRating;
  reason?: string;
  comment?: string;
}

export interface LarkAnswerEvaluationRecord extends LarkAnswerBinding {
  rating: LarkAnswerRating | null;
  reason: string | null;
  comment: string | null;
  operatorId: string | null;
  revision: number;
  updatedAt: number;
}

const RatingSchema = z.enum(["positive", "progress", "negative"]);
const SourceSchema = z.object({
  botId: z.string(),
  appId: z.string(),
  chatId: z.string(),
  messageId: z.string(),
});
const DeliverySchema = z.object({
  messageId: z.string(),
  cardId: z.string().nullable(),
  threadId: z.string().nullable(),
});
const ScheduleSchema = z.object({
  scheduleId: z.string().min(1),
  runId: z.string().min(1),
  agentId: z.string().nullable(),
});
const RecordSchema = z.object({
  agentId: z.string(),
  sessionId: z.string(),
  invocationId: z.string(),
  turnId: z.string(),
  source: SourceSchema,
  delivery: DeliverySchema,
  carrierId: z.string(),
  policySnapshot: z.record(z.string(), z.unknown()),
  schedule: ScheduleSchema.optional(),
  rating: RatingSchema.nullable(),
  reason: z.string().nullable(),
  comment: z.string().nullable(),
  operatorId: z.string().nullable(),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().finite().nonnegative().optional(),
});
const StoreSchema = z.object({
  version: z.literal(1),
  records: z.array(RecordSchema).max(5000),
});

const MAX_REASON = 2000;
const MAX_COMMENT = 4000;

const EvaluationInputSchema = z.object({
  operatorId: z.string().min(1),
  rating: RatingSchema,
  reason: z.string().optional(),
  comment: z.string().optional(),
});

function sameSchedule(a: LarkAnswerSchedule | undefined, b: LarkAnswerSchedule | undefined) {
  return (
    a?.scheduleId === b?.scheduleId &&
    a?.runId === b?.runId &&
    (a?.agentId ?? null) === (b?.agentId ?? null)
  );
}
function sameIdentity(a: LarkAnswerBinding, b: LarkAnswerBinding): boolean {
  return (
    a.agentId === b.agentId &&
    a.sessionId === b.sessionId &&
    a.invocationId === b.invocationId &&
    a.turnId === b.turnId &&
    a.source.botId === b.source.botId &&
    a.source.appId === b.source.appId &&
    a.source.chatId === b.source.chatId &&
    a.source.messageId === b.source.messageId &&
    a.delivery.messageId === b.delivery.messageId &&
    a.delivery.cardId === b.delivery.cardId &&
    a.delivery.threadId === b.delivery.threadId &&
    sameSchedule(a.schedule, b.schedule)
  );
}

/** One daemon owner per private store. Durable final-answer evaluation ledger. */
export class LarkAnswerEvaluationService {
  private readonly records = new Map<string, LarkAnswerEvaluationRecord>();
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
        this.records.set(record.carrierId, {
          ...record,
          updatedAt: record.updatedAt ?? this.now(),
        });
      }
      this.prune();
      this.persist();
    }
  }

  registerAnswer(binding: LarkAnswerBinding): LarkAnswerEvaluationRecord {
    this.prune();
    const existing = this.records.get(binding.carrierId);
    if (existing) {
      if (!sameIdentity(existing, binding)) throw new Error("Lark answer carrier owner changed");
      return { ...existing };
    }
    if (this.records.size >= this.maxEntries)
      throw new Error("Lark answer evaluation limit reached");
    const record: LarkAnswerEvaluationRecord = {
      ...binding,
      source: { ...binding.source },
      delivery: { ...binding.delivery },
      policySnapshot: { ...binding.policySnapshot },
      ...(binding.schedule ? { schedule: { ...binding.schedule } } : {}),
      rating: null,
      reason: null,
      comment: null,
      operatorId: null,
      revision: 0,
      updatedAt: this.now(),
    };
    const candidate = new Map(this.records);
    candidate.set(binding.carrierId, record);
    this.commit(candidate);
    return { ...record };
  }

  evaluate(carrierId: string, input: LarkAnswerEvaluationInput): LarkAnswerEvaluationRecord {
    this.prune();
    const parsed = EvaluationInputSchema.parse(input);
    const record = this.records.get(carrierId);
    if (!record) throw new Error("Lark answer evaluation target not found");
    const reason = typeof parsed.reason === "string" ? parsed.reason.slice(0, MAX_REASON) : null;
    const comment =
      typeof parsed.comment === "string" ? parsed.comment.slice(0, MAX_COMMENT) : null;
    if (
      record.rating === parsed.rating &&
      record.operatorId === parsed.operatorId &&
      record.reason === reason &&
      record.comment === comment
    )
      return { ...record };
    const updated: LarkAnswerEvaluationRecord = {
      ...record,
      rating: parsed.rating,
      operatorId: parsed.operatorId,
      reason,
      comment,
      revision: record.revision + 1,
      updatedAt: this.now(),
    };
    const candidate = new Map(this.records);
    candidate.set(carrierId, updated);
    this.commit(candidate);
    return { ...updated };
  }

  recordCardDelivery(
    carrierId: string,
    delivery: LarkEvaluationCardDelivery,
    answerPreview: string,
    answerDelivery?: LarkAnswerDelivery,
  ): void {
    const record = this.records.get(carrierId);
    if (!record) throw new Error("Lark answer evaluation target not found");
    const candidate = new Map(this.records);
    candidate.set(carrierId, {
      ...record,
      ...(answerDelivery ? { delivery: { ...answerDelivery } } : {}),
      policySnapshot: {
        ...record.policySnapshot,
        larkAnswerPreview: answerPreview.slice(0, 240),
        larkEvaluationCard: { ...delivery },
      },
      updatedAt: this.now(),
    });
    this.commit(candidate);
  }

  get(carrierId: string): LarkAnswerEvaluationRecord | null {
    this.prune();
    const record = this.records.get(carrierId);
    return record ? { ...record } : null;
  }

  list(): LarkAnswerEvaluationRecord[] {
    this.prune();
    const result: LarkAnswerEvaluationRecord[] = [];
    for (const record of this.records.values()) result.push({ ...record });
    return result;
  }

  private persist(records = this.records): void {
    writePrivateFileAtomicSync(
      this.filePath,
      JSON.stringify({ version: 1, records: [...records.values()] }),
    );
  }

  private commit(candidate: Map<string, LarkAnswerEvaluationRecord>): void {
    // A failed atomic replacement must not publish uncommitted authority.
    this.persist(candidate);
    this.records.clear();
    for (const [id, record] of candidate) this.records.set(id, record);
  }

  private prune(): void {
    const cutoff = this.now() - this.retentionMs;
    const candidate = new Map(this.records);
    for (const [id, record] of this.records) {
      if (record.updatedAt <= cutoff) {
        candidate.delete(id);
      }
    }
    if (candidate.size !== this.records.size) this.commit(candidate);
  }
}
