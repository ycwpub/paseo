import type { RecoveryNativeStart, RecoveryStartContext } from "./agent-sdk-types.js";
import { NativeResponseHistory } from "./native-response-history.js";

export function recoveryNativeAckTimeout(options?: { nativeAckTimeoutMs?: number }): number {
  const timeout = options?.nativeAckTimeoutMs ?? 5000;
  if (!Number.isFinite(timeout) || timeout <= 0 || timeout > 30_000)
    throw new Error("Recovery native acknowledgement deadline must be in (0, 30000] ms");
  return timeout;
}

export function assertRecoveryStart(context?: RecoveryStartContext): void {
  context?.signal.throwIfAborted();
  context?.assertCurrent();
}

/** Abort only this wait; late operations must still check authority before side effects. */
export async function awaitRecoveryStart<T>(
  operation: Promise<T>,
  context?: RecoveryStartContext,
): Promise<T> {
  if (!context) return operation;
  assertRecoveryStart(context);
  let abort!: () => void;
  const canceled = new Promise<never>((_, reject) => {
    abort = () => reject(context.signal.reason);
    context.signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([operation, canceled]);
    assertRecoveryStart(context);
    return result;
  } finally {
    context.signal.removeEventListener("abort", abort);
  }
}

interface PendingProof {
  context: RecoveryStartContext;
  turnId?: string;
  owns?: () => boolean;
  matches?: (raw: unknown, ingress: object) => boolean;
  resolve: (proof: RecoveryNativeStart) => void;
  reject: (error: Error) => void;
}

/** One recovery waiter; lifetime conservative reply history never donates old ownership. */
export class RecoveryNativeAck {
  private readonly responses = new NativeResponseHistory();
  private pending?: PendingProof;

  begin(context: RecoveryStartContext) {
    assertRecoveryStart(context);
    if (this.pending) throw new Error("A recovery acknowledgement is already pending");
    let resolve!: PendingProof["resolve"];
    let reject!: PendingProof["reject"];
    const proof = new Promise<RecoveryNativeStart>((yes, no) => {
      resolve = yes;
      reject = no;
    });
    // A terminal may arrive while the adapter is still finishing submission.
    void proof.catch(() => {});
    const pending: PendingProof = { context, resolve, reject };
    this.pending = pending;
    return {
      wait: async () => {
        const result = await awaitRecoveryStart(proof, context);
        if (!pending.owns?.()) throw new Error("Recovery native reply ownership expired");
        return result;
      },
      dispose: () => {
        if (this.pending === pending) this.pending = undefined;
      },
    };
  }

  submitted(turnId: string, owns: () => boolean, matches: PendingProof["matches"]): void {
    const pending = this.pending;
    if (!pending) return;
    assertRecoveryStart(pending.context);
    pending.turnId = turnId;
    pending.owns = owns;
    pending.matches = matches;
    pending.context.submitted(turnId);
  }

  observe(id: unknown, raw: unknown, ingress: object): void {
    if (typeof id !== "string" || !id || id.length > 512 || id.trim() !== id) return;
    const historical = this.responses.mayHaveSeen(id);
    this.responses.add(id);
    const pending = this.pending;
    if (historical || !pending?.turnId || !pending.owns?.() || !pending.matches?.(raw, ingress))
      return;
    try {
      assertRecoveryStart(pending.context);
      pending.resolve({ turnId: pending.turnId, nativeReplyId: id });
    } catch {
      this.fail("Recovery native reply ownership expired");
    }
  }

  fail(message: string): void {
    this.pending?.reject(new Error(message));
  }
}
