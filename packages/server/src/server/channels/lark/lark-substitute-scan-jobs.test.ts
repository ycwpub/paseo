import { afterEach, expect, it, vi } from "vitest";
import { LarkSubstituteScanJobs } from "./lark-substitute-scan-jobs.js";
afterEach(() => vi.useRealTimers());
const summary = { enabledModeCount: 1, groupScanCount: 0, privateScanCount: 1 };
it("returns immediately and preserves the same running job beyond the RPC deadline", async () => {
  vi.useFakeTimers();
  const jobs = new LarkSubstituteScanJobs();
  let finish!: (result: typeof summary) => void;
  const run = vi.fn(
    () =>
      new Promise<typeof summary>((resolve) => {
        finish = resolve;
      }),
  );
  const first = jobs.start("mode", { lookbackMinutes: 360, excludeRecentMinutes: 350 }, run);
  await Promise.resolve();
  expect(first.job.status).toBe("running");
  expect(jobs.start("mode", { lookbackMinutes: 360, excludeRecentMinutes: 350 }, run).job.id).toBe(
    first.job.id,
  );
  expect(run).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(61_000);
  expect(jobs.read("mode", first.job.id).job.status).toBe("running");
  finish(summary);
  await Promise.resolve();
  await Promise.resolve();
  expect(jobs.read("mode", first.job.id)).toMatchObject({
    ...summary,
    job: { status: "completed" },
  });
  jobs.stop();
});
it("cancels the underlying scan and ignores its late result", async () => {
  const jobs = new LarkSubstituteScanJobs();
  let signal!: AbortSignal, finish!: (result: typeof summary) => void;
  const result = jobs.start("mode", undefined, (options) => {
    signal = options.signal;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  await Promise.resolve();
  expect(jobs.read("mode", result.job.id, true).job.status).toBe("cancelled");
  expect(signal.aborted).toBe(true);
  finish(summary);
  await Promise.resolve();
  await Promise.resolve();
  expect(jobs.read("mode", result.job.id).job.status).toBe("cancelled");
  jobs.stop();
});
it("retains the actual failure, validates mode ownership, and bounds total runtime", async () => {
  vi.useFakeTimers();
  const jobs = new LarkSubstituteScanJobs();
  const failed = jobs.start("bad", undefined, async () => {
    throw new Error("话题详情未读取成功");
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(jobs.read("bad", failed.job.id)).toMatchObject({
    error: "话题详情未读取成功",
    job: { status: "failed" },
  });
  expect(() => jobs.read("other", failed.job.id)).toThrow("扫描");
  const long = jobs.start("long", undefined, () => new Promise(() => {}));
  for (let i = 0; i < 8; i++) {
    await vi.advanceTimersByTimeAsync(110_000);
    jobs.read("long", long.job.id);
  }
  await vi.advanceTimersByTimeAsync(20_001);
  expect(jobs.read("long", long.job.id)).toMatchObject({
    job: { status: "failed" },
    error: expect.stringContaining("15 分钟"),
  });
  jobs.stop();
});
it("retains targeted scope and rejects changes to selected chats during a running job", async () => {
  const jobs = new LarkSubstituteScanJobs();
  const range = {
    lookbackMinutes: 60,
    excludeRecentMinutes: 10,
    targets: [{ chatId: "10", kind: "private" as const }],
  };
  const run = vi.fn(() => new Promise<typeof summary>(() => {}));
  try {
    const first = jobs.start("mode", range, run);
    expect(jobs.start("mode", range, run).job.id).toBe(first.job.id);
    expect(() =>
      jobs.start("mode", { ...range, targets: [{ chatId: "11", kind: "private" }] }, run),
    ).toThrow("正在扫描");
    expect(() =>
      jobs.start("mode", { lookbackMinutes: 60, excludeRecentMinutes: 10 }, run),
    ).toThrow("正在扫描");
    await Promise.resolve();
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    jobs.stop();
  }
});

it("rejects a conflicting range instead of silently replacing an active scan", async () => {
  const jobs = new LarkSubstituteScanJobs();
  jobs.start(
    "mode",
    { lookbackMinutes: 360, excludeRecentMinutes: 350 },
    () => new Promise(() => {}),
  );
  expect(() =>
    jobs.start("mode", { lookbackMinutes: 60, excludeRecentMinutes: 10 }, async () => summary),
  ).toThrow("扫描");
  jobs.stop();
});
