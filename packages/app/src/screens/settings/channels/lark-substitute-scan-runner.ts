import type { ScanLarkSubstituteTasksOptions } from "@getpaseo/client";
import type {
  LarkSubstituteTaskScanRange,
  SessionOutboundMessage,
} from "@getpaseo/protocol/messages";
export type SubstituteScanResult = Extract<
  SessionOutboundMessage,
  { type: "channel.lark.substitute_task.scan.response" }
>["payload"];

function waitForScanPoll(signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      reject(new Error("扫描已取消"));
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, 1000);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}

export async function runLarkSubstituteScan(input: {
  scan: (options: ScanLarkSubstituteTasksOptions) => Promise<SubstituteScanResult>;
  modeId: string;
  scanRange: LarkSubstituteTaskScanRange;
  background: boolean;
  signal: AbortSignal;
  onProgress?: (result: SubstituteScanResult) => void;
}): Promise<SubstituteScanResult> {
  let jobId: string | undefined;
  let running = false;
  const cancel = (id: string) => {
    void input.scan({ modeId: input.modeId, jobId: id, cancel: true }).catch(() => undefined);
  };
  const request = (options: ScanLarkSubstituteTasksOptions): Promise<SubstituteScanResult> => {
    input.signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const abort = () => reject(new Error("扫描已取消"));
      input.signal.addEventListener("abort", abort, { once: true });
      void input.scan(options).then(
        (result) => {
          input.signal.removeEventListener("abort", abort);
          if (input.signal.aborted) {
            // A start RPC can outlive the page before its job ID is known.
            if (!options.jobId && result.job?.status === "running") cancel(result.job.id);
            reject(new Error("扫描已取消"));
          } else resolve(result);
          return undefined;
        },
        (error) => {
          input.signal.removeEventListener("abort", abort);
          reject(error);
        },
      );
    });
  };
  try {
    if (input.signal.aborted) throw new Error("扫描已取消");
    let result = await request({
      modeId: input.modeId,
      scanRange: input.scanRange,
      ...(input.background ? { background: true } : {}),
    });
    for (;;) {
      jobId = result.job?.id;
      running = result.job?.status === "running";
      if (input.signal.aborted) throw new Error("扫描已取消");
      input.onProgress?.(result);
      if (result.error) throw new Error(result.error);
      if (!input.background) return result;
      if (!result.job) throw new Error("宿主未返回后台扫描进度，请更新宿主");
      if (result.job.status === "cancelled") throw new Error("扫描已取消");
      if (result.job.status === "completed") return result;
      if (result.job.status === "failed") throw new Error("扫描失败，请重试");
      await waitForScanPoll(input.signal);
      result = await request({ modeId: input.modeId, jobId });
    }
  } finally {
    if (jobId && running) cancel(jobId);
  }
}
