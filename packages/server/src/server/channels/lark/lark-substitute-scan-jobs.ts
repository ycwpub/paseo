import { randomUUID } from "node:crypto";
import type {
  LarkSubstituteScanJob,
  LarkSubstituteTaskScanRange,
} from "@getpaseo/protocol/channel/lark/substitute-task-rpc-schemas";
import type { PersonalSubstituteScanProgress } from "./lark-personal-substitute-scan.js";

interface Summary {
  enabledModeCount: number;
  groupScanCount: number;
  privateScanCount: number;
}
interface Job {
  modeId: string;
  range: string;
  controller: AbortController;
  state: LarkSubstituteScanJob;
  summary: Summary;
  error: string | null;
  deadline: NodeJS.Timeout;
  cleanup: NodeJS.Timeout;
}
export interface SubstituteScanRunOptions {
  signal: AbortSignal;
  progress: (progress: PersonalSubstituteScanProgress) => void;
  now: number;
}
export class LarkSubstituteScanJobs {
  private readonly jobs = new Map<string, Job>();
  start(
    modeId: string,
    range: LarkSubstituteTaskScanRange | undefined,
    run: (options: SubstituteScanRunOptions) => Promise<Summary>,
  ) {
    const previous = this.jobs.get(modeId);
    const key = JSON.stringify(range ?? null);
    if (previous?.state.status === "running") {
      if (previous.range !== key) throw new Error("当前替身正在扫描，请先取消或等待完成");
      previous.cleanup.refresh();
      return this.snapshot(previous);
    }
    if (previous) this.release(previous);
    const now = Date.now();
    const controller = new AbortController();
    const job: Job = {
      modeId,
      range: key,
      controller,
      state: {
        id: randomUUID(),
        status: "running",
        stage: "directory",
        processed: 0,
        total: 0,
        startedAt: new Date(now).toISOString(),
        elapsedMs: 0,
      },
      summary: { enabledModeCount: 0, groupScanCount: 0, privateScanCount: 0 },
      error: null,
      deadline: setTimeout(
        () => this.finish(job, "failed", "扫描超过 15 分钟，请缩小范围后重试"),
        900_000,
      ),
      cleanup: setTimeout(() => this.release(job), 120_000),
    };
    job.deadline.unref();
    job.cleanup.unref();
    this.jobs.set(modeId, job);
    void Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return run({
          signal: controller.signal,
          now,
          progress: (value) => {
            if (job.state.status === "running") Object.assign(job.state, value);
          },
        });
      })
      .then(
        (summary) => {
          if (job.state.status !== "running") return undefined;
          job.summary = summary;
          this.finish(job, "completed");
          return undefined;
        },
        (error) => {
          if (job.state.status === "running")
            this.finish(job, "failed", error instanceof Error ? error.message : String(error));
        },
      );
    return this.snapshot(job);
  }
  read(modeId: string, id: string, cancel = false) {
    const job = this.jobs.get(modeId);
    if (!job || job.state.id !== id) throw new Error("扫描已结束或不存在，请重新扫描");
    job.cleanup.refresh();
    if (cancel && job.state.status === "running") this.finish(job, "cancelled");
    return this.snapshot(job);
  }
  stop() {
    for (const job of this.jobs.values()) this.release(job);
  }
  private finish(job: Job, status: LarkSubstituteScanJob["status"], error: string | null = null) {
    if (job.state.status !== "running") return;
    job.state.status = status;
    job.error = error;
    job.state.elapsedMs = Date.now() - Date.parse(job.state.startedAt);
    clearTimeout(job.deadline);
    if (status !== "completed") job.controller.abort(new Error(error ?? "扫描已取消"));
    clearTimeout(job.cleanup);
    job.cleanup = setTimeout(() => this.release(job), 300_000);
    job.cleanup.unref();
  }
  private release(job: Job) {
    clearTimeout(job.deadline);
    clearTimeout(job.cleanup);
    job.controller.abort(new Error("扫描已停止"));
    if (this.jobs.get(job.modeId) === job) this.jobs.delete(job.modeId);
  }
  private snapshot(job: Job) {
    return {
      ...job.summary,
      error: job.error,
      job: {
        ...job.state,
        elapsedMs:
          job.state.status === "running"
            ? Date.now() - Date.parse(job.state.startedAt)
            : job.state.elapsedMs,
      },
    };
  }
}
