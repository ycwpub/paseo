import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { writePrivateFileAtomic } from "../../../private-files.js";
import { personalToolManifest, personalToolSchemas, type PersonalSendInput } from "./schemas.js";

export interface PersonalToolHost {
  accounts(): Promise<unknown>;
  chats(accountId: string, accountVersion: number, query?: string): Promise<unknown>;
  contacts(accountId: string, accountVersion: number, queries: string[]): Promise<unknown>;
  prepare(input: PersonalSendInput): Promise<{
    recheck(): void;
    deliver(requestId: string): Promise<{ messageId: string }>;
  }>;
}
const Receipt = z.object({
  accountId: z.string(),
  accountVersion: z.number().int().positive(),
  requestId: z.string(),
  chatId: z.string(),
  messageId: z.string().nullable(),
  sourceMessageId: z.string().optional(),
  status: z.enum(["sending", "sent", "failed", "unknown"]),
  error: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
  acknowledgement: z.literal("protocol").optional(),
});
type DeliveryReceipt = z.infer<typeof Receipt>;
const RecordSchema = z.object({ fingerprint: z.string(), receipt: Receipt });
const Ledger = z.record(z.string(), RecordSchema);
const uncertain = "发送结果不确定，请在飞书核对；不会自动重发。";
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");

export class LarkPersonalTools {
  private readonly file: string;
  private records: z.infer<typeof Ledger> = {};
  private tail: Promise<unknown> = Promise.resolve();
  private readonly inflight = new Map<string, Promise<DeliveryReceipt>>();
  private stopped = false;
  constructor(
    home: string,
    private readonly host: PersonalToolHost,
    private readonly authorize: (caller: string, method: string) => void = () => {},
  ) {
    this.file = path.join(home, "channels/lark-personal-tools/receipts.json");
  }
  async initialize() {
    try {
      this.records = Ledger.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    let interrupted = false;
    for (const record of Object.values(this.records)) {
      if (record.receipt.status !== "sending") continue;
      interrupted = true;
      Object.assign(record.receipt, {
        status: "unknown",
        error: uncertain,
        updatedAt: new Date().toISOString(),
      });
    }
    if (interrupted) await writePrivateFileAtomic(this.file, JSON.stringify(this.records));
  }
  private active() {
    if (this.stopped) throw new Error("Lark personal tools stopped");
  }
  async call(caller: string, method: string, params: Record<string, unknown>): Promise<unknown> {
    this.active();
    z.string().min(1).max(256).parse(caller);
    this.authorize(caller, method);
    if (method === "list") {
      personalToolSchemas.accounts.parse(params);
      return personalToolManifest;
    }
    switch (method) {
      case "accounts":
        personalToolSchemas.accounts.parse(params);
        return this.host.accounts();
      case "chats": {
        const q = personalToolSchemas.chats.parse(params);
        return this.host.chats(q.accountId, q.accountVersion, q.query);
      }
      case "contacts": {
        const q = personalToolSchemas.contacts.parse(params);
        return this.host.contacts(q.accountId, q.accountVersion, q.queries);
      }
      case "receipt": {
        const q = personalToolSchemas.receipt.parse(params);
        return structuredClone(this.records[this.key(caller, q)]?.receipt ?? null);
      }
      case "send":
        return this.send(caller, personalToolSchemas.send.parse(params));
      case "reply":
        return this.send(caller, personalToolSchemas.reply.parse(params));
      default:
        throw new Error("Unknown Lark personal tool");
    }
  }
  private key(
    caller: string,
    input: { accountId: string; accountVersion: number; requestId: string },
  ) {
    return hash([caller, input.accountId, input.accountVersion, input.requestId]);
  }
  private persist(key: string, fingerprint: string, receipt: DeliveryReceipt) {
    const previous = this.tail;
    const write = (async () => {
      await previous;
      const next = { ...this.records, [key]: { fingerprint, receipt } };
      await writePrivateFileAtomic(this.file, JSON.stringify(next));
      this.records[key] = { fingerprint, receipt };
    })();
    this.tail = write.catch(() => {});
    return write;
  }
  private send(caller: string, input: PersonalSendInput): Promise<DeliveryReceipt> {
    const key = this.key(caller, input);
    const fingerprint = hash([
      input.chatId,
      input.text,
      input.messageId ?? null,
      input.mentions ?? [],
    ]);
    const existing = this.records[key];
    // A synchronous reservation prevents races even before the durable write completes.
    const pending = this.inflight.get(key);
    if (existing && existing.fingerprint !== fingerprint)
      return Promise.reject(new Error("requestId 已用于不同的目标或正文，请使用原参数查询回执。"));
    if (pending) return pending.then((receipt) => structuredClone(receipt));
    if (existing) return Promise.resolve(structuredClone(existing.receipt));
    if (Object.keys(this.records).length >= 10000)
      return Promise.reject(new Error("发送回执已达容量上限，请保留账本并检查。"));
    const createdAt = new Date().toISOString();
    const receipt: DeliveryReceipt = {
      accountId: input.accountId,
      accountVersion: input.accountVersion,
      requestId: input.requestId,
      chatId: input.chatId,
      ...(input.messageId ? { sourceMessageId: input.messageId } : {}),
      status: "sending",
      messageId: null,
      error: null,
      createdAt,
      updatedAt: createdAt,
    };
    this.records[key] = { fingerprint, receipt };
    const work = this.perform(key, fingerprint, receipt, input, caller);
    this.inflight.set(key, work);
    void work.finally(() => this.inflight.delete(key)).catch(() => {});
    return work.then((result) => structuredClone(result));
  }
  private async perform(
    key: string,
    fingerprint: string,
    receipt: DeliveryReceipt,
    input: PersonalSendInput,
    caller: string,
  ) {
    let prepared: Awaited<ReturnType<PersonalToolHost["prepare"]>>;
    try {
      this.active();
      this.authorize(caller, input.messageId ? "reply" : "send");
      prepared = await this.host.prepare(input);
    } catch {
      const failed = {
        ...receipt,
        status: "failed" as const,
        error: "账号、会话或回复目标不可用，请重新查询账号和会话；未发送消息。",
        updatedAt: new Date().toISOString(),
      };
      return this.finish(key, fingerprint, failed);
    }
    try {
      await this.persist(key, fingerprint, receipt);
    } catch (error) {
      delete this.records[key];
      throw error;
    }
    try {
      this.active();
      this.authorize(caller, input.messageId ? "reply" : "send");
      prepared.recheck();
    } catch {
      const failed = {
        ...receipt,
        status: "failed" as const,
        error: "账号已退出、连接已变化或服务已停止；未发送消息，请重新查询账号。",
        updatedAt: new Date().toISOString(),
      };
      return this.finish(key, fingerprint, failed);
    }
    let final: DeliveryReceipt;
    try {
      // Same numeric protocol ID on every retry; never pass arbitrary caller requestId to the wire.
      const protocolId = BigInt(`0x${key.slice(0, 15)}`).toString();
      const sent = await prepared.deliver(protocolId);
      if (!/^[1-9]\d*$/u.test(sent.messageId)) throw new Error("Invalid protocol acknowledgement");
      final = {
        ...receipt,
        status: "sent",
        messageId: sent.messageId,
        acknowledgement: "protocol",
        updatedAt: new Date().toISOString(),
      };
    } catch {
      final = {
        ...receipt,
        status: "unknown",
        error: uncertain,
        updatedAt: new Date().toISOString(),
      };
    }
    return this.finish(key, fingerprint, final);
  }
  private async finish(key: string, fingerprint: string, final: DeliveryReceipt) {
    try {
      await this.persist(key, fingerprint, final);
    } catch {
      // The durable sending entry already prevents replay on restart. Keep the ACK
      // in memory when the terminal write fails, rather than stranding a phantom send.
      final = { ...final, error: "回执保存失败；请在飞书核对，勿重新发送。" };
      this.records[key] = { fingerprint, receipt: final };
    }
    return final;
  }
  async close() {
    this.stopped = true;
    await Promise.allSettled(this.inflight.values());
    await this.tail;
  }
}
