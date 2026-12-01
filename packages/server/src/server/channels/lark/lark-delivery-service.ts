import { existsSync, readFileSync } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import { ensurePrivateFile, writePrivateFileAtomicSync } from "../../private-files.js";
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
  cardId: z.string().nullable().optional(),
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
    if (existsSync(this.filePath)) {
      ensurePrivateFile(this.filePath);
      const stored = StoreSchema.parse(JSON.parse(readFileSync(this.filePath, "utf8")));
      for (const receipt of stored.receipts) {
        this.receipts.set(key(receipt), { ...receipt, updatedAt: receipt.updatedAt ?? this.now() });
      }
      for (const source of stored.recalledSources)
        this.recalledSources.set(this.sourceKey(source), {
          ...source,
          updatedAt: source.updatedAt ?? this.now(),
        });
      this.prune();
      this.persist();
    }
  }

  get(target: LarkDeliveryTarget): LarkDeliveryReceipt | null {
    this.prune();
    const receipt = this.receipts.get(key(target));
    if (receipt && receipt.appId !== target.appId) throw new Error("Lark delivery owner changed");
    return receipt ? { ...receipt } : null;
  }

  private persist(): void {
    writePrivateFileAtomicSync(
      this.filePath,
      JSON.stringify({
        version: 1,
        receipts: [...this.receipts.values()],
        recalledSources: [...this.recalledSources.values()],
      }),
    );
  }

  private sourceKey(source: LarkMessageDeletedEvent & { botId: string }): string {
    return JSON.stringify([source.botId, source.appId, source.chatId, source.messageId]);
  }

  /** Bounded by the store caps; never forget unresolved or active remote operations. */
  private prune(): void {
    const cutoff = this.now() - this.retentionMs;
    const protectedSources = new Set<string>();
    let changed = false;
    for (const [id, receipt] of this.receipts) {
      const active =
        receipt.status === "pending" ||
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
    if (changed) this.persist();
  }

  private assertSourceLive(target: LarkDeliveryTarget): void {
    if (this.isSourceRevoked(target)) throw new Error("Lark source message revoked");
  }

  isSourceRevoked(target: LarkDeliveryTarget): boolean {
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

  recallSource(botId: string, event: LarkMessageDeletedEvent): LarkDeliveryTarget[] {
    this.prune();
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
    this.persist();
    return targets;
  }

  async prepareCard(
    target: LarkDeliveryTarget,
    create: () => Promise<string | null>,
  ): Promise<string | null> {
    this.prune();
    this.assertSourceLive(target);
    const known = this.get(target);
    if (known?.status === "revoked" || known?.status === "revoke_requested")
      throw new Error("Lark delivery revoked");
    if (known?.cardId !== undefined) return known.cardId;
    const active = this.preparing.get(key(target));
    if (active) return active;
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
    this.receipts.set(key(target), receipt);
    this.persist();
    const task = (async () => {
      receipt.cardId = await create();
      receipt.updatedAt = this.now();
      this.persist();
      return receipt.cardId;
    })();
    this.preparing.set(key(target), task);
    void task
      .finally(() => {
        this.preparing.delete(key(target));
      })
      .catch(() => {});
    return task;
  }

  async send(
    target: LarkDeliveryTarget,
    payload: LarkMessagePayload,
    send: Sender,
  ): Promise<LarkDeliveryReceipt> {
    this.prune();
    target = { ...target, sourceMessageId: target.sourceMessageId ?? payload.replyMessageId };
    this.assertSourceLive(target);
    const existing = this.get(target);
    if (existing?.digest && existing.digest !== digest(payload))
      throw new Error("Lark delivery payload changed");
    if (existing?.status === "revoked" || existing?.status === "revoke_requested") {
      throw new Error("Lark delivery revoked");
    }
    if (existing?.messageId) return existing;
    const current = this.sending.get(key(target));
    if (current) return current;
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
    this.receipts.set(key(target), receipt);
    this.persist();
    return this.performSend(target, receipt, send);
  }

  private performSend(
    target: LarkDeliveryTarget,
    receipt: LarkDeliveryReceipt,
    send: Sender,
  ): Promise<LarkDeliveryReceipt> {
    const task = (async () => {
      const result = await send(receipt.uuid);
      if (!result.messageId) throw new Error("Lark delivery is missing message_id");
      Object.assign(receipt, result);
      if (receipt.status !== "revoke_requested") receipt.status = "sent";
      receipt.updatedAt = this.now();
      this.persist();
      return { ...receipt };
    })();
    this.sending.set(key(target), task);
    void task
      .finally(() => {
        this.sending.delete(key(target));
      })
      .catch(() => {});
    return task;
  }

  async revoke(target: LarkDeliveryTarget, remove: Remover): Promise<void> {
    const known = this.get(target);
    if (!known) throw new Error("Lark delivery receipt not found");
    if (known.status === "revoked") return;
    const receipt = this.receipts.get(key(target))!;
    receipt.status = "revoke_requested";
    receipt.updatedAt = this.now();
    this.persist();
    const current = this.deleting.get(key(target));
    if (current) return current;
    const task = (async () => {
      await this.sending.get(key(target));
      if (!receipt.messageId)
        throw new Error("Lark delivery outcome unknown; recover revocation first");
      await remove(receipt.messageId);
      receipt.status = "revoked";
      receipt.updatedAt = this.now();
      this.persist();
    })();
    this.deleting.set(key(target), task);
    void task
      .finally(() => {
        this.deleting.delete(key(target));
      })
      .catch(() => {});
    return task;
  }

  async recoverRevocation(
    target: LarkDeliveryTarget,
    payload: LarkMessagePayload,
    send: Sender,
    remove: Remover,
  ): Promise<void> {
    const known = this.get(target);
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
