import { createHash } from "node:crypto";
import type { GoalState } from "../../../../protocol/src/personal-domains.js";

/**
 * Codex goal synchronization (gap 10, D02). The goal's wait state, not its wording, is the truth: one
 * deterministic generation is derived per wait identity, only changed generations are sent, a failed
 * generation is not retried by unrelated updates, and a reconnect may ask once more for a failed one.
 * The transport is injected; this module starts no timers and owns no sessions.
 */
export interface CodexGoalTarget {
  agentId: string;
}
export interface CodexGoalTransport {
  send(
    goalId: string,
    target: CodexGoalTarget,
    params: { waiting: boolean; generation: string },
  ): void | Promise<void>;
}
export interface CodexGoalInput {
  goalId: string;
  state: GoalState;
  waitReason: string | null;
  /** Task done-at; when set the goal is cleared regardless of wait wording. */
  taskDoneAt?: string | null;
}
interface SentState {
  waiting: boolean;
  generation: string;
  failed: boolean;
}

/** The stable generation string: "clear" when not waiting, else "wait:<sha256[:16]>" of the wait identity. */
export function codexGoalGeneration(input: CodexGoalInput): string {
  if (input.taskDoneAt) return "clear";
  const waiting = input.state === "waiting_user" || input.state === "waiting_external";
  if (!waiting) return "clear";
  const digest = createHash("sha256")
    .update(JSON.stringify({ state: input.state, waitReason: input.waitReason ?? "" }))
    .digest("hex")
    .slice(0, 16);
  return `wait:${digest}`;
}

export class CodexGoalSync {
  private readonly sent = new Map<string, SentState>();
  constructor(private readonly transport: CodexGoalTransport | undefined) {}

  private key(goalId: string, agentId: string): string {
    return `${goalId}\u0000${agentId}`;
  }

  private shouldSend(
    key: string,
    waiting: boolean,
    generation: string,
    reconnect: boolean,
  ): boolean {
    const last = this.sent.get(key);
    if (last?.failed && last.waiting === waiting && last.generation === generation && !reconnect)
      return false;
    if (reconnect || !last) return true;
    return last.generation !== generation || last.waiting !== waiting;
  }

  /**
   * Sends one goal generation to one Agent when it changed (or on reconnect). Returns whether a send was
   * attempted, and its outcome.
   */
  syncGoal(
    input: CodexGoalInput,
    target: CodexGoalTarget,
    reconnect = false,
  ): { sent: boolean; failed: boolean } {
    const waiting =
      !input.taskDoneAt && (input.state === "waiting_user" || input.state === "waiting_external");
    const generation = codexGoalGeneration(input);
    const key = this.key(input.goalId, target.agentId);
    if (!this.shouldSend(key, waiting, generation, reconnect))
      return { sent: false, failed: false };
    this.sent.set(key, { waiting, generation, failed: false });
    let failed = false;
    try {
      const result = this.transport?.send(input.goalId, target, { waiting, generation });
      if (result && typeof (result as Promise<void>).catch === "function") {
        (result as Promise<void>).catch(() => {
          this.sent.set(key, { waiting, generation, failed: true });
        });
      }
    } catch {
      failed = true;
    }
    if (failed) this.sent.set(key, { waiting, generation, failed: true });
    return { sent: true, failed };
  }

  /** The in-memory book is deliberately ephemeral; a reconnect reconciliation clears failed markers. */
  reconcile(goalId: string, agentId: string): void {
    const key = this.key(goalId, agentId);
    const last = this.sent.get(key);
    if (last) this.sent.set(key, { ...last, failed: false });
  }

  last(goalId: string, agentId: string): SentState | undefined {
    return this.sent.get(this.key(goalId, agentId));
  }
}
