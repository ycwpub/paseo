import {
  DeviceToolOutcomeSchema,
  DeviceToolReceiptAckSchema,
  deviceToolCanonicalJson,
  deviceToolNeedsForeground,
  type DeviceToolOutcome,
  type DeviceToolReceipt,
  type DeviceToolsDispatch,
} from "../../../protocol/src/device-tools.js";
import {
  NativeHostClaimSchema as DeviceToolClaimSchema,
  nativeHostWrites,
  type NativeHostCall as DeviceToolCall,
  type NativeHostClaim as DeviceToolClaim,
  type NativeHostTool as DeviceToolName,
} from "../../../protocol/src/persona-rpc.js";

export interface JournalEntry {
  claim: DeviceToolClaim;
  resultId: string;
  receipt: DeviceToolReceipt | null;
  acknowledged: boolean;
}
export interface ExecutionJournal {
  /** Atomically and durably insert BEFORE invoking any OS API. Return an existing entry on conflict. */
  reserve(key: string, entry: JournalEntry): Promise<JournalEntry | null>;
  finish(key: string, receipt: DeviceToolReceipt): Promise<void>;
  pending(): Promise<JournalEntry[]>;
  acknowledge(key: string): Promise<void>;
}
export interface PersonaAdapter {
  capabilities(): Promise<DeviceToolName[]>;
  execute(call: DeviceToolCall, context: PersonaExecutionContext): Promise<DeviceToolOutcome>;
}
export interface PersonaExecutionContext {
  executionId: string;
  expiresAt: number;
  currentAuthority(): boolean;
  signal: AbortSignal;
}
export interface PersonaTransport {
  /** Supplied by the authenticated Paseo session. This module creates no socket, token or hub. */
  dispatch(message: DeviceToolsDispatch): Promise<unknown>;
}
export function claimKey(c: DeviceToolClaim): string {
  return [c.ownerId, c.deviceId, c.requestId, c.revision, c.claimId].join("/");
}
export class PersonaExecutor {
  private running = new Map<
    string,
    { canonical: string; task: Promise<void>; controller: AbortController }
  >();
  private cancelled = new Set<string>();
  private disposed = false;
  constructor(
    readonly input: {
      identity: { ownerId: string; deviceId: string; revision: number };
      journal: ExecutionJournal;
      adapter: PersonaAdapter;
      transport: PersonaTransport;
      now: () => number;
      resultId: () => string;
      foreground: () => boolean;
      /** Parent must abort on logout, registration replacement or permission revocation. */
      signal?: AbortSignal;
      authority?: (claim: DeviceToolClaim) => boolean;
    },
  ) {}

  async execute(value: unknown): Promise<void> {
    const c = DeviceToolClaimSchema.parse(value);
    if (!this.currentAuthority(c) || c.deadline <= this.input.now())
      return Promise.reject(new Error("Expired or mismatched native claim"));
    const key = claimKey(c);
    const active = this.running.get(key);
    const canonical = deviceToolCanonicalJson(c);
    if (active) {
      if (active.canonical !== canonical) throw new Error("Conflicting native claim tuple");
      return active.task;
    }
    const controller = new AbortController();
    const abort = () => controller.abort();
    this.input.signal?.addEventListener("abort", abort, { once: true });
    const task = this.run(c, controller).finally(() => {
      this.input.signal?.removeEventListener("abort", abort);
      this.running.delete(key);
    });
    this.running.set(key, { canonical, task, controller });
    return task;
  }
  private currentAuthority(c: DeviceToolClaim): boolean {
    const { identity } = this.input;
    return (
      !this.disposed &&
      !this.cancelled.has(claimKey(c)) &&
      !this.input.signal?.aborted &&
      c.ownerId === identity.ownerId &&
      c.deviceId === identity.deviceId &&
      c.registrationRevision === identity.revision &&
      (this.input.authority?.(c) ?? true)
    );
  }
  cancel(c: DeviceToolClaim): void {
    const key = claimKey(c);
    this.cancelled.add(key);
    this.running.get(key)?.controller.abort();
  }
  dispose(): void {
    this.disposed = true;
    for (const active of this.running.values()) active.controller.abort();
  }
  private async run(c: DeviceToolClaim, controller: AbortController): Promise<void> {
    const key = claimKey(c);
    const entry: JournalEntry = {
      claim: c,
      resultId: this.input.resultId(),
      receipt: null,
      acknowledged: false,
    };
    const old = await this.input.journal.reserve(key, entry);
    if (old) {
      if (deviceToolCanonicalJson(old.claim) !== deviceToolCanonicalJson(c))
        throw new Error("Conflicting native claim tuple");
      if (old.acknowledged) return;
      return this.deliver(old);
    }
    let outcome: DeviceToolOutcome;
    try {
      if (!(await this.input.adapter.capabilities()).includes(c.call.tool))
        outcome = {
          status: "failed",
          error: { code: "unsupported", message: "Native capability unavailable" },
        };
      else if (
        (nativeHostWrites(c.call.tool) ||
          deviceToolNeedsForeground(
            c.call.tool as Parameters<typeof deviceToolNeedsForeground>[0],
          ) ||
          c.call.tool.startsWith("maps.")) &&
        !this.input.foreground()
      )
        outcome = {
          status: "failed",
          error: { code: "unavailable", message: "Open Paseo on this device first" },
        };
      else if (
        c.deadline <= this.input.now() ||
        controller.signal.aborted ||
        !this.currentAuthority(c)
      )
        outcome = {
          status: "failed",
          error: {
            code: "unavailable",
            message: "Claim expired or revoked before native execution",
          },
        };
      else
        outcome = DeviceToolOutcomeSchema.parse(
          await this.input.adapter.execute(c.call, {
            executionId: `${key}/${entry.resultId}`,
            expiresAt: c.deadline,
            currentAuthority: () => this.currentAuthority(c),
            signal: controller.signal,
          }),
        );
    } catch {
      // An exception after entering native code does not prove a write was not applied.
      outcome = {
        status: "unknown",
        error: {
          code: "native_error",
          message: "Native execution interrupted; inspect device state before retrying",
        },
      };
    }
    if (
      outcome.status === "succeeded" &&
      (!this.currentAuthority(c) || controller.signal.aborted || c.deadline <= this.input.now())
    )
      outcome = {
        status: "unknown",
        error: {
          code: "native_error",
          message:
            "Native result arrived after lease revocation; inspect device state before retrying",
        },
      };
    entry.receipt = {
      requestId: c.requestId,
      revision: c.revision,
      claimId: c.claimId,
      resultId: entry.resultId,
      ...outcome,
    };
    await this.input.journal.finish(key, entry.receipt);
    await this.deliver(entry);
  }
  private async deliver(entry: JournalEntry): Promise<void> {
    const c = entry.claim;
    if (!entry.receipt) {
      entry.receipt = {
        requestId: c.requestId,
        revision: c.revision,
        claimId: c.claimId,
        resultId: entry.resultId,
        status: "unknown",
        error: {
          code: "native_error",
          message: "Process ended after durable reservation; native operation will not be repeated",
        },
      };
      await this.input.journal.finish(claimKey(c), entry.receipt);
    }
    const response = await this.input.transport.dispatch({
      action: "receipt",
      receipt: entry.receipt,
    });
    const data = response as { action?: string; data?: { ack?: unknown } };
    const ack = DeviceToolReceiptAckSchema.parse(data.data?.ack);
    if (
      data.action !== "receipt" ||
      ack.ownerId !== c.ownerId ||
      ack.deviceId !== c.deviceId ||
      ack.requestId !== c.requestId ||
      ack.revision !== c.revision ||
      ack.claimId !== c.claimId ||
      ack.resultId !== entry.resultId
    )
      throw new Error("Native receipt ACK mismatch");
    await this.input.journal.acknowledge(claimKey(c));
  }
  /** Call before accepting new claims, once per session. Never replay the native side effect. */
  async recover(): Promise<void> {
    for (const entry of await this.input.journal.pending()) {
      if (
        entry.claim.ownerId === this.input.identity.ownerId &&
        entry.claim.deviceId === this.input.identity.deviceId
      )
        await this.deliver(entry);
    }
  }
}
