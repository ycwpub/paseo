import type { Logger } from "pino";
import type { PendingForegroundRun } from "../agent/agent-run-state.js";
import type { AgentSession, AgentStreamEvent } from "../agent/agent-sdk-types.js";
import { getAgentStreamEventTurnId } from "../agent/agent-sdk-types.js";
import type { InvocationAccounting } from "./agent-invocation-accounting.js";

export async function persistFailedInvocation(options: {
  accounting?: InvocationAccounting;
  invocationId: string;
  invokedProvider: boolean;
  startedTurnId?: string;
  stagedEvents: readonly AgentStreamEvent[];
  logger: Logger;
  agentId: string;
}): Promise<void> {
  const {
    accounting,
    invocationId,
    invokedProvider,
    startedTurnId,
    stagedEvents,
    logger,
    agentId,
  } = options;
  try {
    if (startedTurnId) await accounting?.failed(invocationId, invokedProvider, stagedEvents);
    else await accounting?.failed(invocationId, invokedProvider);
  } catch (err) {
    logger.error({ err, agentId }, "Failed to persist invocation failure");
  }
}

/** Returns whether the session needs replacement because the provider did not settle. */
export async function settleStartedProviderTurn(options: {
  session: AgentSession;
  turnId?: string;
  pendingRun: Pick<PendingForegroundRun, "settled" | "stagedEvents">;
  interrupt: () => Promise<boolean>;
  wait: (terminal: Promise<void>) => Promise<"completed" | "timed_out">;
  logger: Logger;
  agentId: string;
}): Promise<boolean> {
  const { session, turnId, pendingRun, interrupt, wait, logger, agentId } = options;
  if (!turnId || pendingRun.settled) return false;
  const isTerminal = (event: AgentStreamEvent) =>
    getAgentStreamEventTurnId(event) === turnId &&
    (event.type === "turn_completed" ||
      event.type === "turn_failed" ||
      event.type === "turn_canceled");
  let resolveTerminal!: () => void;
  const terminal = new Promise<void>((resolve) => {
    resolveTerminal = resolve;
  });
  let unsubscribe = () => {};
  try {
    // Manager startup events are staged until accounting succeeds, so its run promise
    // cannot observe the provider's terminal event during startup cleanup.
    unsubscribe = session.subscribe((event) => {
      if (isTerminal(event)) resolveTerminal();
    });
    if (pendingRun.stagedEvents.some(isTerminal)) resolveTerminal();
    else await interrupt();
    return (await wait(terminal)) === "timed_out";
  } catch (err) {
    logger.error({ err, agentId }, "Failed to settle provider after startup failure");
    return true;
  } finally {
    try {
      unsubscribe();
    } catch (err) {
      logger.error({ err, agentId }, "Failed to detach provider startup observer");
    }
  }
}
