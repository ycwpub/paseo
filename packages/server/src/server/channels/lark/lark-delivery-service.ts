import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import { StoreOperations, readOptionalFile } from "../async-storage.js";
import type {
  LarkDeliveryTarget,
  LarkMessagePayload,
  LarkMessageDeletedEvent,
} from "./lark-transport-types.js";
import type { LarkThreadReplyResult } from "./lark-client-adapter.js";

const ReceiptSchema = z.object({
  botId: z.string(),
  appId: z.string(),
  chatId: z.string(),
  deliveryId: z.string(),
  uuid: z.string().uuid(),
  digest: z.string(),
  status: z.enum(["pending", "sent", "revoke_requested", "revoked"]),
  messageId: z.string().nullable(),
  threadId: z.string().nullable(),
  /** 发送失败或进程中断留下的原因；与 failedAt 一起把 pending 从“在途”变成“可重试”。 */
  error: z.string().optional(),
  failedAt: z.number().finite().nonnegative().optional(),
  cardId: z.string().nullable().optional(),
  cardPreparation: z.enum(["started", "complete"]).optional(),
  sourceMessageId: z.string().optional(),
  sourceChatId: z.string().optional(),
  updatedAt: z.number().finite().nonnegative().optional(),
});
const RecalledSourceSchema = z.object({
  botId: z.string(),
  appId: z.string(),
  chatId: z.string(),
  messageId: z.string(),
  updatedAt: z.number().finite().nonnegative().optional(),
});
const StoreSchema = z.object({
  version: z.literal(1),
  receipts: z.array(ReceiptSchema).max(5000),
  recalledSources: z.array(RecalledSourceSchema).max(5000).default([]),
});
export type LarkDeliveryReceipt = z.infer<typeof ReceiptSchema> & { updatedAt: number };
type RecalledSource = z.infer<typeof RecalledSourceSchema> & { updatedAt: number };
type Sender = (uuid: string) => Promise<LarkThreadReplyResult>;
type Remover = (messageId: string) => Promise<void>;
/** 在途投递超过这个时间还没落定，就认定为上一次进程遗留，标记失败而不是永久占位。 */
const STALE_PENDING_MS = 10 * 60_000;

/** Durable preparation failure is not a CardKit capability fallback. */
export class LarkCardPreparationError extends Error {}

function abortable<T>(task: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return task;
  return new Promise((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(signal.reason);
    };
    void task.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

function key(target: LarkDeliveryTarget): string {
  return JSON.stringify([target.botId, target.chatId, target.deliveryId]);
}
function digest(payload: LarkMessagePayload): string {
  return createHash("sha256")
    .update(JSON.stringify([payload.msgType, payload.content, payload.replyMessageId ?? null]))
    .digest("hex");
}

/** One daemon owner per private store. Persist intent before any remote side effect. */
export class LarkDeliveryService {
  private readonly operations = new StoreOperations();
  private loaded = false;
  private storageError: unknown;
  private readonly receipts = new Map<string, LarkDeliveryReceipt>();
  private readonly sending = new Map<string, Promise<LarkDeliveryReceipt>>();
  private readonly deleting = new Map<string, Promise<void>>();
  private readonly preparing = new Map<string, Promise<string | null>>();
  private readonly recalledSources = new Map<string, RecalledSource>();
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
  }

  static async open(
    options: ConstructorParameters<typeof LarkDeliveryService>[0],
  ): Promise<LarkDeliveryService> {
    const service = new LarkDeliveryService(options);
    await service.initialize();
    return service;
  }

  async initialize(): Promise<void> {
    return await this.operations.run(async () => {
      if (this.loaded) return;
      const raw = await readOptionalFile(this.filePath);
      if (raw !== null) {
        await ensurePrivateFileAsync(this.filePath);
        const stored = StoreSchema.parse(JSON.parse(raw));
        for (const receipt of stored.receipts) {
          this.receipts.set(key(receipt), {
            ...receipt,
            updatedAt: receipt.updatedAt ?? this.now(),
          });
        }
        for (const source of stored.recalledSources)
          this.recalledSources.set(this.sourceKey(source), {
            ...source,
            updatedAt: source.updatedAt ?? this.now(),
          });
        await this.prune();
        await this.persist();
      }
      this.loaded = true;
    });
  }

  async get(target: LarkDeliveryTarget): Promise<LarkDeliveryReceipt | null> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      await this.prune();
      const receipt = this.receipts.get(key(target));
      if (receipt && receipt.appId !== target.appId) throw new Error("Lark delivery owner changed");
      return receipt ? { ...receipt } : null;
    });
  }

  /** Synchronous in-memory receipt read for card authorization checks. */
  peek(target: LarkDeliveryTarget): LarkDeliveryReceipt | null {
    this.ensureLoaded();
    const receipt = this.receipts.get(key(target));
    if (receipt && receipt.appId !== target.appId) throw new Error("Lark delivery owner changed");
    return receipt ? { ...receipt } : null;
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (this.storageError) throw this.storageError;
    if (!this.loaded)
      throw new Error("Delivery store is not loaded; await LarkDeliveryService.open()");
  }

  private async persist(): Promise<void> {
    try {
      await writePrivateFileAtomic(
        this.filePath,
        JSON.stringify({
          version: 1,
          receipts: [...this.receipts.values()],
          recalledSources: [...this.recalledSources.values()],
        }),
      );
    } catch (error) {
      this.storageError = error;
      throw error;
    }
  }

  private sourceKey(source: LarkMessageDeletedEvent & { botId: string }): string {
    return JSON.stringify([source.botId, source.appId, source.chatId, source.messageId]);
  }

  /** 上一次进程在发送中途消失时留痕并让出投递位，避免消息永久丢失且无人知晓。 */
  private settleStalePending(id: string, receipt: LarkDeliveryReceipt): boolean {
    if (receipt.status !== "pending" || receipt.failedAt) return false;
    if (this.sending.has(id) || this.preparing.has(id) || this.deleting.has(id)) return false;
    if (receipt.updatedAt > this.now() - STALE_PENDING_MS) return false;
    receipt.error = "投递超时未完成，结果未知；不会自动重发";
    receipt.failedAt = this.now();
    receipt.updatedAt = this.now();
    return true;
  }

  /** Bounded by the store caps; never forget unresolved or active remote operations. */
  private async prune(): Promise<void> {
    const cutoff = this.now() - this.retentionMs;
    const protectedSources = new Set<string>();
    let changed = false;
    for (const [id, receipt] of this.receipts) {
      if (this.settleStalePending(id, receipt)) changed = true;
      const active =
        (receipt.status === "pending" && !receipt.failedAt) ||
        receipt.status === "revoke_requested" ||
        this.sending.has(id) ||
        this.preparing.has(id) ||
        this.deleting.has(id);
      if (active && receipt.sourceMessageId)
        protectedSources.add(
          this.sourceKey({
            ...receipt,
            chatId: receipt.sourceChatId ?? receipt.chatId,
            messageId: receipt.sourceMessageId,
          }),
        );
      if (!active && receipt.updatedAt <= cutoff) {
        this.receipts.delete(id);
        changed = true;
      }
    }
    for (const [id, source] of this.recalledSources) {
      if (!protectedSources.has(id) && source.updatedAt <= cutoff) {
        this.recalledSources.delete(id);
        changed = true;
      }
    }
    if (changed) await this.persist();
  }

  private assertSourceLive(target: LarkDeliveryTarget): void {
    if (this.isSourceRevoked(target)) throw new Error("Lark source message revoked");
  }

  isSourceRevoked(target: LarkDeliveryTarget): boolean {
    this.ensureLoaded();
    return Boolean(
      target.sourceMessageId &&
      this.recalledSources.has(
        this.sourceKey({
          ...target,
          chatId: target.sourceChatId ?? target.chatId,
          messageId: target.sourceMessageId,
        }),
      ),
    );
  }

  isReplyMessage(target: LarkDeliveryTarget, event: LarkMessageDeletedEvent): boolean {
    this.ensureLoaded();
    return [...this.receipts.values()].some(
      (receipt) =>
        receipt.botId === target.botId &&
        receipt.appId === target.appId &&
        receipt.appId === event.appId &&
        receipt.chatId === event.chatId &&
        receipt.messageId === event.messageId &&
        receipt.sourceMessageId === target.sourceMessageId &&
        (receipt.sourceChatId ?? receipt.chatId) === (target.sourceChatId ?? target.chatId),
    );
  }

  async recallSource(botId: string, event: LarkMessageDeletedEvent): Promise<LarkDeliveryTarget[]> {
    return await this.operations.run(async () => {
      this.ensureLoaded();
      await this.prune();
      const sources = new Map<string, RecalledSource>();
      const addSource = (chatId: string, messageId: string) => {
        const source = { appId: event.appId, botId, chatId, messageId, updatedAt: this.now() };
        sources.set(this.sourceKey(source), source);
      };
      addSource(event.chatId, event.messageId);
      for (const receipt of this.receipts.values()) {
        if (
          receipt.botId === botId &&
          receipt.appId === event.appId &&
          receipt.chatId === event.chatId &&
          receipt.messageId === event.messageId &&
          receipt.sourceMessageId
        )
          addSource(receipt.sourceChatId ?? receipt.chatId, receipt.sourceMessageId);
      }
      const newCount = [...sources.keys()].filter((id) => !this.recalledSources.has(id)).length;
      if (this.recalledSources.size + newCount > this.maxEntries)
        throw new Error("Lark recalled source limit reached");
      for (const [id, source] of sources) this.recalledSources.set(id, source);
      const targets: LarkDeliveryTarget[] = [];
      for (const receipt of this.receipts.values()) {
        if (receipt.botId !== botId || receipt.appId !== event.appId) continue;
        if (receipt.chatId === event.chatId && receipt.messageId === event.messageId) {
          receipt.status = "revoked";
          receipt.updatedAt = this.now();
          targets.push({ ...receipt });
          continue;
        }
        if (
          receipt.sourceMessageId &&
          sources.has(
            this.sourceKey({
              ...receipt,
              chatId: receipt.sourceChatId ?? receipt.chatId,
              messageId: receipt.sourceMessageId,
            }),
          ) &&
          receipt.status !== "revoked"
        ) {
          receipt.status = "revoke_requested";
          receipt.updatedAt = this.now();
          targets.push({ ...receipt });
        }
      }
      await this.persist();
      return targets;
    });
  }

  async prepareCard(
    target: LarkDeliveryTarget,
    create: () => Promise<string | null>,
    signal?: AbortSignal,
  ): Promise<string | null> {
    const result = await this.operations.run(async () => {
      signal?.throwIfAborted();
      this.ensureLoaded();
      await this.prune();
      this.assertSourceLive(target);
      const known = await this.get(target);
      if (known?.status === "revoked" || known?.status === "revoke_requested")
        throw new Error("Lark delivery revoked");
      if (known?.cardId !== undefined) return { task: Promise.resolve(known.cardId) };
      const active = this.preparing.get(key(target));
      if (active) return { task: active };
      if (known?.cardPreparation === "started")
        throw new LarkCardPreparationError("Lark card preparation outcome is unknown");
      if (!known && this.receipts.size >= this.maxEntries)
        throw new Error("Lark delivery receipt limit reached");
      const receipt: LarkDeliveryReceipt = known ?? {
        ...target,
        uuid: randomUUID(),
        digest: "",
        status: "pending",
        messageId: null,
        threadId: null,
        updatedAt: this.now(),
      };
      receipt.cardPreparation = "started";
      this.receipts.set(key(target), receipt);
      await this.persist();
      const task = abortable(
        this.operations.detached(async () => {
          const cardId = await create();
          return await this.operations.run(async () => {
            this.ensureLoaded();
            const current = this.receipts.get(key(target))!;
            current.cardId = cardId;
            current.cardPreparation = "complete";
            current.updatedAt = this.now();
            await this.persist();
            return cardId;
          });
        }),
        signal,
      );
      this.preparing.set(key(target), task);
      void task
        .finally(() => {
          if (this.preparing.get(key(target)) === task) this.preparing.delete(key(target));
        })
        .catch(() => {});
      return { task };
    });
    try {
      return await result.task;
    } catch (error) {
      signal?.throwIfAborted();
      throw new LarkCardPreparationError(
        error instanceof Error ? error.message : "Lark card preparation failed",
        { cause: error },
      );
    }
  }

  async send(
    target: LarkDeliveryTarget,
    payload: LarkMessagePayload,
    send: Sender,
    signal?: AbortSignal,
  ): Promise<LarkDeliveryReceipt> {
    signal?.throwIfAborted();
    target = { ...target, sourceMessageId: target.sourceMessageId ?? payload.replyMessageId };
    const result = await this.operations.run(async () => {
      this.ensureLoaded();
      await this.prune();
      this.assertSourceLive(target);
      const existing = await this.get(target);
      if (existing?.digest && existing.digest !== digest(payload))
        throw new Error("Lark delivery payload changed");
      if (existing?.status === "revoked" || existing?.status === "revoke_requested") {
        throw new Error("Lark delivery revoked");
      }
      if (existing?.messageId) return { task: Promise.resolve(existing) };
      const current = this.sending.get(key(target));
      if (current) return { task: current };
      if (!existing && this.receipts.size >= this.maxEntries)
        throw new Error("Lark delivery receipt limit reached");
      const receipt: LarkDeliveryReceipt = existing ?? {
        ...target,
        uuid: randomUUID(),
        digest: digest(payload),
        status: "pending",
        messageId: null,
        threadId: null,
        updatedAt: this.now(),
      };
      receipt.digest = digest(payload);
      receipt.sourceMessageId = target.sourceMessageId;
      delete receipt.error;
      delete receipt.failedAt;
      this.receipts.set(key(target), receipt);
      await this.persist();
      return { task: this.performSend(target, receipt, send, signal) };
    });
    return result.task;
  }

  private async performSend(
    target: LarkDeliveryTarget,
    receipt: LarkDeliveryReceipt,
    send: Sender,
    signal?: AbortSignal,
  ): Promise<LarkDeliveryReceipt> {
    const confirmed = this.operations.detached(async () => {
      const result = await send(receipt.uuid).catch(async (error: unknown) => {
        await this.operations.run(async () => {
          this.ensureLoaded();
          const current = this.receipts.get(key(target));
          if (!current) return;
          current.error = error instanceof Error ? error.message : String(error);
          current.failedAt = this.now();
          current.updatedAt = this.now();
          await this.persist();
        });
        throw error;
      });
      if (!result.messageId) throw new Error("Lark delivery is missing message_id");
      return await this.operations.run(async () => {
        this.ensureLoaded();
        const current = this.receipts.get(key(target))!;
        Object.assign(current, result);
        delete current.error;
        delete current.failedAt;
        if (current.status !== "revoke_requested" && current.status !== "revoked")
          current.status = "sent";
        current.updatedAt = this.now();
        await this.persist();
        return { ...current };
      });
    });
    const task = abortable(confirmed, signal);
    this.sending.set(key(target), task);
    void task
      .finally(() => {
        if (this.sending.get(key(target)) === task) this.sending.delete(key(target));
      })
      .catch(() => {});
    return task;
  }

  async revoke(target: LarkDeliveryTarget, remove: Remover): Promise<void> {
    const result = await this.operations.run(async () => {
      this.ensureLoaded();
      const known = await this.get(target);
      if (!known) throw new Error("Lark delivery receipt not found");
      if (known.status === "revoked") return { task: Promise.resolve() };
      const receipt = this.receipts.get(key(target))!;
      receipt.status = "revoke_requested";
      receipt.updatedAt = this.now();
      await this.persist();
      const deleting = this.deleting.get(key(target));
      if (deleting) return { task: deleting };
      const task = this.operations.detached(async () => {
        await this.sending.get(key(target));
        const messageId = this.receipts.get(key(target))?.messageId;
        if (!messageId) throw new Error("Lark delivery outcome unknown; recover revocation first");
        await remove(messageId);
        await this.operations.run(async () => {
          this.ensureLoaded();
          const current = this.receipts.get(key(target))!;
          current.status = "revoked";
          current.updatedAt = this.now();
          await this.persist();
        });
      });
      this.deleting.set(key(target), task);
      void task
        .finally(() => {
          this.deleting.delete(key(target));
        })
        .catch(() => {});
      return { task };
    });
    await result.task;
  }

  async recoverRevocation(
    target: LarkDeliveryTarget,
    payload: LarkMessagePayload,
    send: Sender,
    remove: Remover,
  ): Promise<void> {
    const known = await this.get(target);
    if (!known || known.status !== "revoke_requested" || known.digest !== digest(payload)) {
      throw new Error("Lark delivery revocation recovery mismatch");
    }
    const receipt = this.receipts.get(key(target))!;
    if (!receipt.messageId) {
      await (this.sending.get(key(target)) ?? this.performSend(target, receipt, send));
    }
    await this.revoke(target, remove);
  }
}
