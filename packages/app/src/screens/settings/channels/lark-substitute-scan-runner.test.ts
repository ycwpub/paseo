import { afterEach, expect, it, vi } from "vitest";
import { runLarkSubstituteScan } from "./lark-substitute-scan-runner";
afterEach(() => vi.useRealTimers());
const job = (status = "running") => ({
  id: "job",
  status,
  stage: "messages",
  processed: 1,
  total: 2,
  startedAt: new Date().toISOString(),
  elapsedMs: 61000,
});
const result = (status = "running", error: string | null = null) => ({
  enabledModeCount: 1,
  groupScanCount: 0,
  privateScanCount: 1,
  tasks: [],
  error,
  job: job(status),
});
it("starts and polls the same background job while publishing progress", async () => {
  vi.useFakeTimers();
  const scan = vi.fn().mockResolvedValueOnce(result()).mockResolvedValueOnce(result("completed"));
  const progress = vi.fn();
  const pending = runLarkSubstituteScan({
    scan,
    modeId: "mode",
    scanRange: { lookbackMinutes: 360, excludeRecentMinutes: 350 },
    background: true,
    signal: new AbortController().signal,
    onProgress: progress,
  });
  await vi.advanceTimersByTimeAsync(1000);
  await expect(pending).resolves.toMatchObject({ job: { status: "completed" } });
  expect(scan.mock.calls.map(([request]) => request)).toEqual([
    {
      modeId: "mode",
      scanRange: { lookbackMinutes: 360, excludeRecentMinutes: 350 },
      background: true,
    },
    { modeId: "mode", jobId: "job" },
  ]);
  expect(progress).toHaveBeenCalledTimes(2);
});
it("cancels the server job when the page aborts and stops polling", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const scan = vi.fn().mockResolvedValue(result());
  const pending = runLarkSubstituteScan({
    scan,
    modeId: "mode",
    scanRange: { lookbackMinutes: 60, excludeRecentMinutes: 10 },
    background: true,
    signal: controller.signal,
  });
  const assertion = expect(pending).rejects.toThrow("扫描已取消");
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  await assertion;
  expect(scan).toHaveBeenLastCalledWith({ modeId: "mode", jobId: "job", cancel: true });
  await vi.advanceTimersByTimeAsync(3000);
  expect(scan).toHaveBeenCalledTimes(2);
});
it("preserves the old synchronous call and surfaces actual background errors", async () => {
  const scan = vi.fn().mockResolvedValue(result("completed"));
  const scanRange = { lookbackMinutes: 60, excludeRecentMinutes: 10 };
  await runLarkSubstituteScan({
    scan,
    modeId: "mode",
    scanRange,
    background: false,
    signal: new AbortController().signal,
  });
  expect(scan).toHaveBeenCalledWith({ modeId: "mode", scanRange });
  scan.mockResolvedValue(result("failed", "话题详情未读取成功"));
  await expect(
    runLarkSubstituteScan({
      scan,
      modeId: "mode",
      scanRange,
      background: true,
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("话题详情未读取成功");
});

it("cancels immediately during an outstanding poll RPC", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const scan = vi
    .fn()
    .mockResolvedValueOnce(result())
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockResolvedValue(result("cancelled"));
  const pending = runLarkSubstituteScan({
    scan,
    modeId: "mode",
    scanRange: { lookbackMinutes: 60, excludeRecentMinutes: 10 },
    background: true,
    signal: controller.signal,
  });
  const assertion = expect(pending).rejects.toThrow("扫描已取消");
  await vi.advanceTimersByTimeAsync(1000);
  controller.abort();
  await assertion;
  expect(scan).toHaveBeenLastCalledWith({ modeId: "mode", jobId: "job", cancel: true });
});

it("cancels a late start response after the page has already closed", async () => {
  const controller = new AbortController();
  let finish!: (value: ReturnType<typeof result>) => void;
  const scan = vi
    .fn()
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    )
    .mockResolvedValue(result("cancelled"));
  const progress = vi.fn();
  const pending = runLarkSubstituteScan({
    scan,
    modeId: "mode",
    scanRange: { lookbackMinutes: 60, excludeRecentMinutes: 10 },
    background: true,
    signal: controller.signal,
    onProgress: progress,
  });
  const assertion = expect(pending).rejects.toThrow("扫描已取消");
  controller.abort();
  await assertion;
  finish(result());
  await Promise.resolve();
  expect(scan).toHaveBeenLastCalledWith({ modeId: "mode", jobId: "job", cancel: true });
  expect(progress).not.toHaveBeenCalled();
});
