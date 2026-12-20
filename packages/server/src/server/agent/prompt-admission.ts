/** Abort-aware wait. Callers fence side effects and stop the owned provider on abort. */
export async function awaitAdmission<T>(
  operation: Promise<T>,
  signal?: AbortSignal,
  onAbort?: () => void,
): Promise<T> {
  if (!signal) return operation;
  let abort: (() => void) | undefined;
  try {
    const result = await new Promise<T>((resolve, reject) => {
      abort = () => {
        onAbort?.();
        reject(signal.reason ?? new Error("Agent admission aborted"));
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void operation.then(resolve, reject);
    });
    signal.throwIfAborted();
    return result;
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

/** One absolute deadline, shared by queue serialization, preparation, steer and startup. */
export class PromptAdmission {
  private readonly controller = new AbortController();
  private timer?: ReturnType<typeof setTimeout>;
  private deadline: number;
  readonly signal = this.controller.signal;

  constructor(timeoutMs?: number | null, message = "Agent dispatch admission deadline exceeded") {
    if (timeoutMs == null) {
      this.deadline = Number.POSITIVE_INFINITY;
      return;
    }
    this.deadline = Date.now() + timeoutMs;
    this.timer = setTimeout(() => this.abort(new Error(message)), timeoutMs);
  }

  assertActive(): void {
    if (Date.now() >= this.deadline)
      this.abort(new Error("Agent dispatch admission deadline exceeded"));
    this.signal.throwIfAborted();
  }

  get expired(): boolean {
    return Date.now() >= this.deadline;
  }

  wait<T>(operation: Promise<T>): Promise<T> {
    return awaitAdmission(operation, this.signal);
  }

  limitStartup(timeoutMs: number, message: string): void {
    this.assertActive();
    const deadline = Date.now() + timeoutMs;
    if (deadline >= this.deadline) return;
    this.deadline = deadline;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.abort(new Error(message)), timeoutMs);
  }

  abort(reason: unknown): void {
    this.controller.abort(reason);
    this.dispose();
  }

  dispose(): void {
    if (this.timer) clearTimeout(this.timer);
  }
}
