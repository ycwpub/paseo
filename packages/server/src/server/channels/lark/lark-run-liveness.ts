import type { RunLivenessReminder } from "@getpaseo/protocol/run-liveness-messages";
import type { AgentRunLiveness } from "@getpaseo/protocol/agent-wait-state";
import type { LarkConversationBinding } from "./lark-conversation-transport.js";

export class LarkRunLiveness {
  private readonly sent = new Map<string, number>();
  private closed = false;
  constructor(
    private readonly current: (id: string) => AgentRunLiveness | null | undefined,
    private readonly bindings: (id: string) => readonly LarkConversationBinding[],
    private readonly send: (
      binding: LarkConversationBinding,
      reminder: RunLivenessReminder,
      text: string,
    ) => Promise<unknown>,
  ) {}
  async reminder(reminder: RunLivenessReminder): Promise<void> {
    const now = Date.now();
    for (const [id, expires] of this.sent) if (expires <= now) this.sent.delete(id);
    const current = this.current(reminder.agentId);
    if (
      this.closed ||
      !current?.stalled ||
      current.runId !== reminder.liveness.runId ||
      current.lastProgressAt !== reminder.liveness.lastProgressAt ||
      current.runtimeGeneration !== reminder.liveness.runtimeGeneration ||
      current.turnId !== reminder.liveness.turnId ||
      this.sent.has(reminder.id) ||
      this.sent.size >= 1024
    )
      return;
    this.sent.set(reminder.id, now + 86_400_000);
    const text = `Agent has made no new progress since ${reminder.liveness.lastProgressAt}${reminder.wait ? ` (provider ${reminder.wait.subtype})` : ""}.`;
    await Promise.all(
      this.bindings(reminder.agentId)
        .filter(
          (binding) => binding.config.enabled !== false && binding.appId === binding.config.appId,
        )
        .map((binding) => this.send(binding, reminder, text)),
    );
  }
  close(): void {
    this.closed = true;
    this.sent.clear();
  }
}
