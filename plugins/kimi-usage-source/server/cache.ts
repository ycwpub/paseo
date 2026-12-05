import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const tone = z.enum(["default", "ok", "warning", "danger"]).optional();
const number = z.number().finite().nullish();
const time = z.string().nullish();
const window = z.object({
  id: z.string(),
  label: z.string(),
  shortLabel: z.string().optional(),
  summary: z.boolean().optional(),
  usedPct: number,
  remainingPct: number,
  resetsAt: time,
  durationSeconds: z.number().optional(),
  runsOutAt: time,
  shortfallPct: number,
  tone,
});
const balance = z.object({
  id: z.string(),
  label: z.string(),
  used: number,
  remaining: number,
  limit: number,
  unit: z.enum(["usd", "credits", "requests", "tokens"]),
  resetsAt: time,
  tone,
});
const detail = z.object({ id: z.string(), label: z.string(), value: z.string(), tone });

// Version 1 also accepts the old daemon snapshot, so successful readings survive migration.
export const AidenUsageCacheSchema = z.object({
  version: z.literal(1),
  usage: z.object({
    providerId: z.string(),
    status: z.literal("available"),
    observedAt: z.string().optional(),
    fetchedAt: time,
    windows: z.array(window),
    balances: z.array(balance).default([]),
    details: z.array(detail).default([]),
  }),
});

export async function writeUsageCache(filePath: string, value: unknown): Promise<void> {
  await mkdir(dirname(filePath), { recursive: true });
  const tempPath = join(dirname(filePath), `.${basename(filePath)}.${randomUUID()}.tmp`);
  try {
    await writeFile(tempPath, JSON.stringify(value, null, 2), "utf8");
    const deadline = performance.now() + 1000;
    let delay = 10;
    for (;;) {
      try {
        await rename(tempPath, filePath);
        return;
      } catch (error) {
        const retryable =
          process.platform === "win32" &&
          error instanceof Error &&
          "code" in error &&
          ["EPERM", "EACCES", "EBUSY"].includes(String(error.code));
        const remaining = deadline - performance.now();
        if (!retryable || remaining <= 0) throw error;
        await sleep(Math.min(delay, remaining));
        if (performance.now() >= deadline) throw error;
        delay = Math.min(delay * 2, 100);
      }
    }
  } catch (error) {
    await rm(tempPath, { force: true });
    throw error;
  }
}
