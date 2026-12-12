import { createHash } from "node:crypto";
import { z } from "zod";
import { StoreOperations, readOptionalFile } from "../../async-storage.js";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../../private-files.js";

const RecordSchema = z.object({
  kind: z.enum([
    "regex-claim",
    "regex-hit",
    "reaction",
    "personal-reaction",
    "sync-card",
    "output-card",
    "session-binding",
    "side-binding",
  ]),
  key: z.string().min(1).max(512),
  state: z.enum(["pending", "complete", "failed", "uncertain"]),
  data: z.record(z.string(), z.unknown()),
  updatedAt: z.number().finite().nonnegative(),
});
export type CapabilityRecord = z.infer<typeof RecordSchema>;
export function capabilityKey(parts: readonly unknown[]): string {
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Feature metadata only. Delivery receipts and authorization remain owned by Paseo. */
export class LarkCapabilityLedger {
  private readonly operations = new StoreOperations();
  private records = new Map<string, CapabilityRecord>();
  private constructor(
    readonly filePath: string,
    private readonly now: () => number,
  ) {}

  static async open(filePath: string, now = Date.now): Promise<LarkCapabilityLedger> {
    const ledger = new LarkCapabilityLedger(filePath, now);
    const raw = await readOptionalFile(filePath);
    if (raw !== null) {
      await ensurePrivateFileAsync(filePath);
      const stored = z
        .object({ version: z.literal(1), records: z.array(RecordSchema).max(16000) })
        .parse(JSON.parse(raw));
      for (const record of stored.records)
        ledger.records.set(`${record.kind}:${record.key}`, record);
    }
    return ledger;
  }
  get(kind: CapabilityRecord["kind"], key: string): CapabilityRecord | null {
    this.operations.assertAvailable();
    const record = this.records.get(`${kind}:${key}`);
    return record ? structuredClone(record) : null;
  }
  list(kind: CapabilityRecord["kind"]): CapabilityRecord[] {
    this.operations.assertAvailable();
    return [...this.records.values()]
      .filter((record) => record.kind === kind)
      .map((record) => structuredClone(record));
  }
  async claim(
    kind: CapabilityRecord["kind"],
    key: string,
    data: CapabilityRecord["data"],
    retryFailed = false,
  ): Promise<boolean> {
    return this.operations.run(async () => {
      const previous = this.get(kind, key);
      if (previous && !(retryFailed && previous.state === "failed")) return false;
      await this.write({ kind, key, state: "pending", data, updatedAt: this.now() });
      return true;
    });
  }
  async set(
    kind: CapabilityRecord["kind"],
    key: string,
    state: CapabilityRecord["state"],
    data: CapabilityRecord["data"],
  ): Promise<void> {
    await this.operations.run(() => this.write({ kind, key, state, data, updatedAt: this.now() }));
  }
  private async write(input: CapabilityRecord): Promise<void> {
    const record = RecordSchema.parse(input);
    if (Buffer.byteLength(JSON.stringify(record.data)) > 128000)
      throw new Error("Lark capability record too large");
    const next = new Map(this.records);
    next.set(`${record.kind}:${record.key}`, record);
    const sameKind = [...next.values()].filter((item) => item.kind === record.kind);
    if (sameKind.length > 2000) {
      // Never evict claims or uncertain remote operations: doing so can duplicate work.
      if (record.kind === "regex-hit") {
        const oldest = sameKind.sort((a, b) => a.updatedAt - b.updatedAt)[0]!;
        next.delete(`${oldest.kind}:${oldest.key}`);
      } else throw new Error("Lark capability ledger full; archive resolved records explicitly");
    }
    await writePrivateFileAtomic(
      this.filePath,
      JSON.stringify({ version: 1, records: [...next.values()] }),
    );
    this.records = next;
  }
}
