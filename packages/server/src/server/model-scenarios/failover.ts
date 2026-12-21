import path from "node:path";
import { orderedModelCandidates, type ModelCandidate } from "@getpaseo/protocol/model-scenarios";
import { isArkOverloadText } from "../agent/ark-overload-auto-continue.js";

export function isModelConcurrencyLockTimeout(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return (
    (error instanceof Error && error.name === "ModelCoordinationTimeoutError") ||
    /timed out waiting for model concurrency lock/i.test(message)
  );
}

export function isModelUnavailable(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  if (
    /abort|cancel|permission|unauthori[sz]ed|forbidden|project|workspace|attachment|image|ENOENT|EACCES|automatic replay stopped|invalid.*(?:option|thinking|mode)/i.test(
      message,
    )
  )
    return false;
  if (isModelConcurrencyLockTimeout(error)) return true;
  // Ark capacity code 3004 / 访问量过大 is not covered by the HTTP-status regex below.
  if (isArkOverloadText(message)) return true;
  return /\b(?:429|500|502|503|504)\b|rate.?limit|overloaded|service unavailable|model.*(?:not[ _-]*found|unavailable|does not exist|unsupported)|provider.*(?:unavailable|not available|not ready|disabled)|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|fetch failed|network.*(?:error|timeout)|connection.*(?:error|closed|reset)|request.*(?:timed? ?out|timeout)/i.test(
    message,
  );
}
type Probe = (candidate: ModelCandidate, cwd: string, signal: AbortSignal) => Promise<void>;
interface Unavailable {
  candidate: ModelCandidate;
  cwd: string;
  error: string;
  delay: number;
  timer?: ReturnType<typeof setTimeout>;
  abort?: AbortController;
  probePending?: boolean;
}
export class ModelFailover {
  private readonly unavailable = new Map<string, Unavailable>();
  private stopped = false;
  constructor(
    private readonly probe: Probe,
    private readonly options: {
      probeIntervalMs?: number;
      probeTimeoutMs?: number;
    } = {},
  ) {}
  private key(candidate: ModelCandidate, cwd: string) {
    return JSON.stringify([candidate.provider, candidate.model, path.resolve(cwd)]);
  }
  candidates(models: readonly ModelCandidate[], cwd: string): ModelCandidate[] {
    return orderedModelCandidates({ models }).filter(
      (candidate) => !this.unavailable.has(this.key(candidate, cwd)),
    );
  }
  select(models: readonly ModelCandidate[], cwd: string): ModelCandidate | undefined {
    return this.candidates(models, cwd)[0];
  }
  fail(candidate: ModelCandidate, cwd: string, error: unknown): boolean {
    if (this.stopped || !isModelUnavailable(error)) return false;
    const key = this.key(candidate, cwd);
    const previous = this.unavailable.get(key);
    if (previous) {
      previous.error = error instanceof Error ? error.message : String(error);
      return true;
    }
    // Bound timers and retained health entries on long-running channel hosts.
    if (this.unavailable.size >= 512) this.remove(this.unavailable.keys().next().value!);
    const entry: Unavailable = {
      candidate,
      cwd,
      error: error instanceof Error ? error.message : String(error),
      delay: this.options.probeIntervalMs ?? 30000,
    };
    this.unavailable.set(key, entry);
    this.schedule(key, entry);
    return true;
  }
  async execute<T>(
    models: readonly ModelCandidate[],
    cwd: string,
    attempt: (candidate: ModelCandidate) => Promise<T>,
    signal?: AbortSignal,
    options?: { shouldFailover?: (error: unknown) => boolean },
  ): Promise<T> {
    signal?.throwIfAborted();
    if (this.stopped) throw new Error("Lark model routing stopped");
    for (const candidate of this.candidates(models, cwd)) {
      signal?.throwIfAborted();
      try {
        return await attempt(candidate);
      } catch (error) {
        signal?.throwIfAborted();
        if (options?.shouldFailover && !options.shouldFailover(error)) throw error;
        if (!this.fail(candidate, cwd, error)) throw error;
      }
    }
    throw this.failureError(models, cwd);
  }
  failureError(models: readonly ModelCandidate[], cwd: string): Error {
    const failures = orderedModelCandidates({ models }).map((candidate) => {
      const entry = this.unavailable.get(this.key(candidate, cwd));
      return `${candidate.provider}/${candidate.model}: ${entry?.error ?? "unavailable"}`;
    });
    return new Error(`所有候选模型不可用：${failures.join("; ")}`);
  }
  errorFor(candidate: ModelCandidate, cwd: string): string | undefined {
    return this.unavailable.get(this.key(candidate, cwd))?.error;
  }
  private schedule(key: string, entry: Unavailable) {
    if (this.stopped) return;
    entry.timer = setTimeout(() => {
      void this.check(key, entry);
    }, entry.delay);
    entry.timer.unref?.();
  }
  private async check(key: string, entry: Unavailable) {
    if (this.stopped || this.unavailable.get(key) !== entry) return;
    entry.timer = undefined;
    if (entry.probePending) {
      this.schedule(key, entry);
      return;
    }
    const controller = new AbortController();
    entry.abort = controller;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const aborted = new Promise<never>((_, reject) => {
      controller.signal.addEventListener(
        "abort",
        () => {
          clearTimeout(timeout);
          reject(controller.signal.reason);
        },
        { once: true },
      );
      timeout = setTimeout(
        () => controller.abort(new Error("Model probe request timed out")),
        this.options.probeTimeoutMs ?? 20000,
      );
      timeout.unref?.();
    });
    entry.probePending = true;
    const probing = Promise.resolve()
      .then(() => this.probe(entry.candidate, entry.cwd, controller.signal))
      .finally(() => {
        entry.probePending = false;
      });
    try {
      await Promise.race([probing, aborted]);
      if (!this.stopped && this.unavailable.get(key) === entry) this.remove(key);
    } catch {
      entry.delay = Math.min(entry.delay * 2, 300000);
      if (!this.stopped && this.unavailable.get(key) === entry) this.schedule(key, entry);
    } finally {
      clearTimeout(timeout);
      entry.abort = undefined;
    }
  }
  private remove(key: string) {
    const entry = this.unavailable.get(key);
    clearTimeout(entry?.timer);
    entry?.abort?.abort(new Error("Model probe stopped"));
    this.unavailable.delete(key);
  }
  stop() {
    this.stopped = true;
    for (const key of this.unavailable.keys()) this.remove(key);
  }
}
