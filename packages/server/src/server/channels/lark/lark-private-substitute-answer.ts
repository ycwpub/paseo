import type { AgentManager, AgentManagerEvent } from "../../agent/agent-manager.js";
import { parseLarkSubstituteSkipAnswer } from "@getpaseo/protocol/channel/lark/substitute-skip-answer";

export { LARK_SUBSTITUTE_SKIP_ANSWER } from "@getpaseo/protocol/channel/lark/substitute-skip-answer";

export type PreparedLarkPrivateSubstituteAnswer =
  | { kind: "skip"; reason: string | null }
  | { kind: "answer"; text: string };

interface PendingPrivateSubstituteAnswer {
  hasSeenRunning: boolean;
  readingMessage: boolean;
  previousMessage: string | null;
  resolve: (answer: PreparedLarkPrivateSubstituteAnswer) => void;
  reject: (error: Error) => void;
}

export class LarkPrivateSubstituteAnswerWaiter {
  private readonly pending = new Map<string, PendingPrivateSubstituteAnswer>();

  hasPending(agentId: string): boolean {
    return this.pending.has(agentId);
  }

  wait(
    agentId: string,
    previousMessage: string | null,
  ): Promise<PreparedLarkPrivateSubstituteAnswer> {
    return new Promise((resolve, reject) => {
      this.pending.set(agentId, {
        hasSeenRunning: false,
        readingMessage: false,
        previousMessage,
        resolve,
        reject,
      });
    });
  }

  cancel(agentId: string, error: Error): void {
    const pending = this.pending.get(agentId);
    if (!pending) return;
    this.pending.delete(agentId);
    pending.reject(error);
  }

  async handle(
    event: AgentManagerEvent,
    agentManager: Pick<AgentManager, "getLastAssistantMessage" | "getPendingPermissions">,
  ): Promise<boolean> {
    if (event.type !== "agent_state") return false;
    const pending = this.pending.get(event.agent.id);
    if (!pending) return false;
    if (event.agent.lifecycle === "running") {
      pending.hasSeenRunning = true;
      return true;
    }
    if (event.agent.lifecycle === "error") {
      this.pending.delete(event.agent.id);
      pending.reject(new Error(event.agent.lastError ?? "Paseo agent failed."));
      return true;
    }
    if (event.agent.lifecycle === "closed") {
      this.pending.delete(event.agent.id);
      pending.reject(new Error("Agent 已关闭，未生成替身回答"));
      return true;
    }
    if (event.agent.lifecycle !== "idle" || !pending.hasSeenRunning) return true;
    const hasPendingInteraction = () =>
      agentManager.getPendingPermissions(event.agent.id).length > 0 ||
      event.agent.waitState?.reason === "question" ||
      event.agent.waitState?.reason === "permission" ||
      event.agent.waitState?.reason === "provider";
    if (hasPendingInteraction()) {
      // A checkpoint's idle is not the answer; require its resumed run before completing.
      pending.hasSeenRunning = false;
      return true;
    }
    if (pending.readingMessage) return true;

    pending.readingMessage = true;
    let message: string | null;
    try {
      message = await agentManager.getLastAssistantMessage(event.agent.id);
    } catch (error) {
      if (this.pending.get(event.agent.id) !== pending) return true;
      this.pending.delete(event.agent.id);
      pending.reject(error instanceof Error ? error : new Error(String(error)));
      return true;
    } finally {
      pending.readingMessage = false;
    }
    if (this.pending.get(event.agent.id) !== pending) return true;
    if (hasPendingInteraction()) {
      pending.hasSeenRunning = false;
      return true;
    }
    this.pending.delete(event.agent.id);
    if (!message || message === pending.previousMessage) {
      pending.reject(new Error("Agent 未生成替身回答"));
      return true;
    }
    const skipped = parseLarkSubstituteSkipAnswer(message);
    if (skipped) {
      pending.resolve({ kind: "skip", reason: skipped.reason });
      return true;
    }
    pending.resolve({ kind: "answer", text: message });
    return true;
  }
}
