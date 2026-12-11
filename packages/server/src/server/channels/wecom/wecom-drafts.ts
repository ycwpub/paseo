import { readFile, readdir, rename, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  WecomApplicationOptionsSchema,
  WecomBotApplicationSchema,
  type WecomBotApplication,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import { WecomUserIdSchema } from "./wecom-channel-store.js";

const ReceiptSchema = z.object({
  version: z.literal(1),
  actor: z.string().min(1).max(4096),
  generation: z.number().int().positive(),
  resumeUntil: z.number().finite(),
  input: WecomApplicationOptionsSchema,
  snapshot: WecomBotApplicationSchema,
  credentials: z.object({ botId: z.string().min(1), secret: z.string().min(1) }).optional(),
  proof: z.object({ userId: WecomUserIdSchema, verifiedAt: z.number().finite() }).optional(),
  baseConfig: z.string(),
  committedConfig: z.string().optional(),
  plannedConfig: z.string().optional(),
});
export type WecomReceipt = z.infer<typeof ReceiptSchema>;
export interface WecomApplicationJob {
  receipt: WecomReceipt;
  abort: AbortController;
  canManage: () => boolean;
  running?: Promise<void>;
  expiration?: ReturnType<typeof setTimeout>;
}
export class WecomDraftStore {
  private readonly root: string;
  private readonly receipts = new Map<string, WecomReceipt>();
  private initialization?: Promise<void>;
  private writes: Promise<void> = Promise.resolve();
  constructor(paseoHome: string) {
    this.root = path.join(paseoHome, "channels", "wecom", "drafts");
  }
  private path(id: string): string {
    if (!/^wecom-[a-f0-9-]{36}$/.test(id)) throw new Error("wecom_application_not_found");
    return path.join(this.root, `${id}.json`);
  }
  initialize(): Promise<void> {
    return (this.initialization ??= this.initializeCache());
  }
  private async initializeCache(): Promise<void> {
    const files = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    for (const file of files) {
      if (!/^wecom-[a-f0-9-]{36}\.json$/.test(file)) continue;
      const id = file.slice(0, -5);
      const receipt = await this.readFile(id);
      if (receipt) this.receipts.set(id, receipt);
    }
  }
  private async readFile(id: string): Promise<WecomReceipt | null> {
    const file = this.path(id);
    try {
      await ensurePrivateFileAsync(file);
      const result = ReceiptSchema.parse(JSON.parse(await readFile(file, "utf8")));
      if (result.snapshot.id !== id) return null;
      return result;
    } catch {
      return null;
    }
  }
  read(id: string): WecomReceipt | null {
    this.path(id);
    const receipt = this.receipts.get(id);
    return receipt ? structuredClone(receipt) : null;
  }
  list(): WecomReceipt[] {
    return [...this.receipts.values()].map((receipt) => structuredClone(receipt));
  }
  private enqueue(work: () => Promise<void>): Promise<void> {
    const pending = this.writes.then(work);
    this.writes = pending.catch(() => {});
    return pending;
  }
  write(
    receipt: WecomReceipt,
    expectedGeneration?: number,
    beforeCommit: () => void = () => {},
  ): Promise<void> {
    const parsed = ReceiptSchema.parse(receipt);
    return this.enqueue(async () => {
      await this.initialize();
      const destination = this.path(parsed.snapshot.id);
      const staged = path.join(this.root, `.${parsed.snapshot.id}.${randomUUID()}.pending`);
      try {
        await writePrivateFileAtomic(staged, JSON.stringify(parsed));
        if (expectedGeneration !== undefined) {
          const current = await this.readFile(parsed.snapshot.id);
          if (
            !current ||
            current.actor !== parsed.actor ||
            current.generation !== expectedGeneration
          ) {
            throw new Error("wecom_stale_generation");
          }
        }
        // No await between the live generation/authority check and commit dispatch.
        beforeCommit();
        await rename(staged, destination);
        this.receipts.set(parsed.snapshot.id, parsed);
      } finally {
        await rm(staged, { force: true });
      }
    });
  }
  remove(id: string): Promise<void> {
    return this.enqueue(async () => {
      await rm(this.path(id), { force: true });
      this.receipts.delete(id);
    });
  }
  async flush(): Promise<void> {
    await this.writes;
  }
}
export function wecomApplicationSnapshot(job: WecomApplicationJob): WecomBotApplication {
  return { ...job.receipt.snapshot };
}
