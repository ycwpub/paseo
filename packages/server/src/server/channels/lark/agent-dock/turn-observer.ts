import type { AgentManagerEvent } from "../../../agent/agent-manager.js";
import type { AgentTimelineItem } from "@getpaseo/protocol/agent-types";
import type { LarkOutputBinding, SyncTurn } from "./output.js";
import { boundTrace } from "./output.js";

export interface LarkNativeTurnSource {
  binding: LarkOutputBinding;
  origin: string;
  syncOverride?: boolean;
}
export interface LarkNativeTurnObserverHost {
  /** Resolve immutable origin and destination from the shared turn authority, not Agent labels. */
  source(agentId: string, turnId: string): Promise<LarkNativeTurnSource | null>;
  blocked(agentId: string): boolean;
  progressMessagesEnabled?(binding: LarkOutputBinding): boolean;
  update(binding: LarkOutputBinding, turn: SyncTurn): Promise<void>;
}
interface ObservedTurn extends LarkNativeTurnSource {
  turnId: string;
  text: string;
  trace: string[];
}

/** Native stream adapter. Missing turn IDs or attribution never acquire a delivery destination. */
export class LarkNativeTurnObserver {
  private readonly turns = new Map<string, ObservedTurn>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly awaitingAttribution = new Map<string, string>();
  private closed = false;
  constructor(private readonly host: LarkNativeTurnObserverHost) {}
  async handle(event: AgentManagerEvent): Promise<void> {
    if (
      this.closed ||
      event.type !== "agent_stream" ||
      !("turnId" in event.event) ||
      !event.event.turnId
    )
      return;
    const task = (this.pending.get(event.agentId) ?? Promise.resolve())
      .catch(() => {})
      .then(() => this.handleStream(event));
    this.pending.set(event.agentId, task);
    try {
      await task;
    } finally {
      if (this.pending.get(event.agentId) === task) this.pending.delete(event.agentId);
    }
  }
  private async handleStream(
    event: Extract<AgentManagerEvent, { type: "agent_stream" }>,
  ): Promise<void> {
    if (this.closed) return;
    if (this.host.blocked(event.agentId)) {
      this.turns.delete(event.agentId);
      this.awaitingAttribution.delete(event.agentId);
      return;
    }
    const stream = event.event;
    if (!("turnId" in stream) || !stream.turnId) return;
    if (stream.type === "turn_started") {
      this.awaitingAttribution.delete(event.agentId);
      await this.start(event.agentId, stream.turnId);
      return;
    }
    if (this.awaitingAttribution.get(event.agentId) === stream.turnId)
      await this.start(event.agentId, stream.turnId);
    const turn = this.turns.get(event.agentId);
    if (terminalState(stream.type)) this.awaitingAttribution.delete(event.agentId);
    if (!turn || turn.turnId !== stream.turnId) return;
    if (stream.type === "timeline") {
      await this.handleTimeline(turn, stream.item);
      return;
    }
    const state = terminalState(stream.type);
    if (!state) return;
    await this.publish(turn, state);
    if (this.turns.get(event.agentId) === turn) this.turns.delete(event.agentId);
  }
  private async handleTimeline(turn: ObservedTurn, item: AgentTimelineItem): Promise<void> {
    if (item.type === "assistant_message") turn.text = item.text;
    if (!this.host.progressMessagesEnabled?.(turn.binding)) return;
    if (item.type === "reasoning") {
      turn.trace = boundTrace([...turn.trace, item.text], { limit: 20, maxBytes: 12000 }, false);
    } else if (item.type !== "assistant_message") {
      return;
    }
    if (turn.origin !== "schedule") await this.publish(turn, "running");
  }
  private async start(agentId: string, turnId: string): Promise<void> {
    if (this.turns.get(agentId)?.turnId === turnId) return;
    const source = await this.host.source(agentId, turnId);
    if (this.closed || this.host.blocked(agentId)) return;
    if (!source) {
      if (this.awaitingAttribution.size < 512) this.awaitingAttribution.set(agentId, turnId);
      return;
    }
    this.awaitingAttribution.delete(agentId);
    if (source.binding.agentId !== agentId || !source.origin.trim())
      throw new Error("Native Lark turn attribution mismatch");
    if (!this.turns.has(agentId) && this.turns.size >= 512)
      throw new Error("Native Lark observed turn limit reached");
    const previous = this.turns.get(agentId);
    if (previous) await this.publish(previous, "interrupted");
    const turn: ObservedTurn = {
      ...source,
      binding: { ...source.binding },
      turnId,
      text: "",
      trace: [],
    };
    this.turns.set(agentId, turn);
    // A scheduled turn may finish with NO_REPLY. Do not leak an empty progress card first.
    if (turn.origin !== "schedule") await this.publish(turn, "running");
  }
  private publish(turn: ObservedTurn, state: SyncTurn["state"]): Promise<void> {
    return this.host.update(turn.binding, {
      turnId: turn.turnId,
      origin: turn.origin,
      syncOverride: turn.syncOverride,
      state,
      text: turn.text,
      ...(turn.trace.length ? { trace: turn.trace.slice() } : {}),
    });
  }
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled(this.pending.values());
    this.turns.clear();
    this.awaitingAttribution.clear();
  }
}
function terminalState(type: string): SyncTurn["state"] | null {
  if (type === "turn_completed") return "completed";
  if (type === "turn_failed") return "failed";
  if (type === "turn_canceled") return "interrupted";
  return null;
}
