import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../../../private-files.js";

export const ThreadBackfillStateSchema = z.object({
  version: z.literal(1),
  kind: z.enum(["main", "topic"]),
  end: z.number().int().nonnegative(),
  sinceMs: z.number().nonnegative(),
  ranges: z.array(
    z.object({ lower: z.number().int().positive(), upper: z.number().int().positive() }),
  ),
  roots: z.array(z.object({ id: z.string().min(1), sinceMs: z.number().nonnegative() })),
  nextRoot: z.number().int().nonnegative(),
  refreshEnd: z.number().int().nonnegative().default(0),
});
export type ThreadBackfillState = z.infer<typeof ThreadBackfillStateSchema>;
export interface ThreadBackfillStateStore {
  load(chatId: string): Promise<unknown>;
  save(chatId: string, state: ThreadBackfillState): Promise<void>;
}

/** Only root IDs, positions and watermarks are persisted; no message bodies or cookies. */
export class LarkThreadBackfillStore implements ThreadBackfillStateStore {
  private readonly directory: string;
  constructor(directory: string, accountId: string, accountVersion: number) {
    this.directory = path.join(
      directory,
      "thread-backfill",
      this.hash(`${accountId}:${accountVersion}`),
    );
  }
  private hash(value: string) {
    return createHash("sha256").update(value).digest("hex");
  }
  private file(chatId: string) {
    return path.join(this.directory, `${this.hash(chatId)}.json`);
  }
  async load(chatId: string): Promise<ThreadBackfillState | undefined> {
    try {
      const file = this.file(chatId);
      await ensurePrivateFileAsync(file);
      return ThreadBackfillStateSchema.parse(JSON.parse(await readFile(file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
  }
  async save(chatId: string, state: ThreadBackfillState): Promise<void> {
    await writePrivateFileAtomic(
      this.file(chatId),
      JSON.stringify(ThreadBackfillStateSchema.parse(state)),
    );
  }
}
