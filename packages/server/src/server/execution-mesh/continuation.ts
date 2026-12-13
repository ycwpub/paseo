import {
  MeshResumeFrameSchema,
  MeshForwardFrameSchema,
  MeshIdSchema,
  type MeshResumeFrame,
  type MeshForwardFrame,
} from "../../../../protocol/src/execution-mesh.js";
import {
  ExtensionDigestSchema,
  assertBoundedJson,
} from "../../../../protocol/src/extension-compatibility.js";
import { deadline, type MeshPath } from "./service.js";

export interface MeshTransport {
  nodeId: string;
  pin: string;
  close(): Promise<void>;
  resume(
    frame: MeshResumeFrame,
    signal: AbortSignal,
  ): Promise<MeshResumeFrame & { accepted: boolean; nodeId: string; pin: string }>;
  forward(frame: MeshForwardFrame, signal: AbortSignal): Promise<unknown>;
}
export interface MeshContinuationPort {
  open(path: MeshPath, signal: AbortSignal): Promise<MeshTransport>;
  /** Authoritatively retire pending effects as unknown; never replay on a fresh session. */
  reset(transport: MeshTransport, signal: AbortSignal): Promise<MeshResumeFrame>;
}
export type MeshConnectionState =
  | "connected"
  | "suspended"
  | "resuming"
  | "reconnecting"
  | "closed";
class ContinuationDenied extends Error {}

/** Owns one logical RPC peer across transport loss, following Persona's node_resume_v1 window. */
export class MeshContinuation {
  private transport?: MeshTransport;
  private stateValue: MeshConnectionState = "suspended";
  private frame: MeshResumeFrame;
  private lostAt: number;
  private readonly controller = new AbortController();
  private readonly pending = new Set<string>();
  private readonly now: () => number;
  constructor(
    private readonly options: {
      nodeId: string;
      principal: string;
      pin: string;
      sessionId: string;
      port: MeshContinuationPort;
      choosePath: () => MeshPath | undefined;
      authorizeForward: (frame: MeshForwardFrame) => void;
      primaryLost?: () => void;
      now?: () => number;
      resumeWindowMs?: number;
    },
  ) {
    MeshIdSchema.parse(options.nodeId);
    MeshIdSchema.parse(options.principal);
    ExtensionDigestSchema.parse(options.pin);
    this.now = options.now ?? Date.now;
    this.frame = MeshResumeFrameSchema.parse({ sessionId: options.sessionId, cursor: 0 });
    this.lostAt = this.now();
    if ((options.resumeWindowMs ?? 60000) < 100 || (options.resumeWindowMs ?? 60000) > 300000)
      throw new Error("Resume window denied");
  }
  get state() {
    return this.stateValue;
  }
  lost(cursor: number): void {
    if (this.stateValue === "closed" || ["resuming", "reconnecting"].includes(this.stateValue))
      throw new Error("Connection cannot suspend during recovery");
    if (cursor < this.frame.cursor) throw new Error("Resume cursor regressed");
    this.frame = MeshResumeFrameSchema.parse({ ...this.frame, cursor });
    this.stateValue = "suspended";
    this.lostAt = this.now();
    this.options.primaryLost?.();
  }
  private async dial(signal: AbortSignal): Promise<MeshTransport> {
    const path = this.options.choosePath();
    if (!path || path.nodeId !== this.options.nodeId || path.pin !== this.options.pin)
      throw new ContinuationDenied("Continuation path identity denied");
    const opening = this.options.port.open(path, signal);
    let abandoned = false;
    // A timed-out dial may still resolve; its socket must never escape ownership.
    void opening
      .then((late) => {
        if (abandoned) return late.close();
        return;
      })
      .catch(() => {});
    let opened: MeshTransport;
    try {
      opened = await deadline(opening, 10000);
    } catch (error) {
      abandoned = true;
      throw error;
    }
    if (
      opened.nodeId !== this.options.nodeId ||
      opened.pin !== this.options.pin ||
      signal.aborted
    ) {
      await opened.close();
      throw new ContinuationDenied("Continuation transport identity denied or connection closed");
    }
    return opened;
  }
  private async resume(opened: MeshTransport, signal: AbortSignal): Promise<boolean> {
    const response = await deadline(opened.resume(this.frame, signal), 10000);
    if (
      response.nodeId !== this.options.nodeId ||
      response.pin !== this.options.pin ||
      response.sessionId !== this.frame.sessionId ||
      response.cursor !== this.frame.cursor
    )
      throw new ContinuationDenied("Resume response identity/cursor denied");
    if (signal.aborted) throw new ContinuationDenied("Connection closed");
    return response.accepted;
  }
  async recover(): Promise<MeshConnectionState> {
    if (this.stateValue !== "suspended")
      throw new Error("Connection recovery already active or closed");
    this.stateValue = "resuming";
    const signal = this.controller.signal;
    const old = this.transport;
    this.transport = undefined;
    let opened: MeshTransport | undefined;
    try {
      if (old) await deadline(old.close(), 10000);
      for (let attempt = 0; attempt < 2; attempt++) {
        if (signal.aborted) throw new Error("Connection closed");
        try {
          opened = await this.dial(signal);
        } catch (error) {
          if (error instanceof ContinuationDenied) throw error;
          if (attempt === 0) continue;
          throw error;
        }
        if (this.now() - this.lostAt >= (this.options.resumeWindowMs ?? 60000)) break;
        let accepted;
        try {
          accepted = await this.resume(opened, signal);
        } catch (error) {
          if (error instanceof ContinuationDenied) throw error;
          await opened.close();
          opened = undefined;
          if (attempt === 0) continue;
          break;
        }
        if (!accepted) break;
        this.transport = opened;
        this.stateValue = "connected";
        return this.stateValue;
      }
      this.stateValue = "reconnecting";
      if (!opened) opened = await this.dial(signal);
      const fresh = MeshResumeFrameSchema.parse(
        await deadline(this.options.port.reset(opened, signal), 10000),
      );
      if (fresh.sessionId === this.frame.sessionId)
        throw new ContinuationDenied("Reset requires a fresh session identity");
      if (signal.aborted) throw new Error("Connection unavailable after reset");
      this.frame = fresh;
      this.transport = opened;
      this.stateValue = "connected";
      return this.stateValue;
    } catch (error) {
      this.stateValue = signal.aborted ? "closed" : "suspended";
      await opened?.close();
      throw error;
    }
  }
  async forward(input: MeshForwardFrame): Promise<unknown> {
    const frame = MeshForwardFrameSchema.parse(input);
    assertBoundedJson(frame.payload, 128 * 1024);
    this.options.authorizeForward(frame);
    if (this.stateValue !== "connected" || !this.transport) throw new Error("Connection not ready");
    if (this.pending.size >= 64 || this.pending.has(frame.operationId))
      throw new Error("Forward pending capacity/identity denied");
    this.pending.add(frame.operationId);
    const sessionId = this.frame.sessionId;
    try {
      const result = await deadline(this.transport.forward(frame, this.controller.signal), 30000);
      if (this.controller.signal.aborted || this.frame.sessionId !== sessionId)
        throw new Error("Forward retired by reset; outcome unknown");
      assertBoundedJson(result);
      this.options.authorizeForward(frame);
      return result;
    } finally {
      this.pending.delete(frame.operationId);
    }
  }
  async close(): Promise<void> {
    this.stateValue = "closed";
    this.controller.abort();
    const transport = this.transport;
    this.transport = undefined;
    await transport?.close();
  }
}
