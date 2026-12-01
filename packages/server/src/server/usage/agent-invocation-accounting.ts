import type { Logger } from "pino";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentRunOptions, AgentStreamEvent, AgentUsage } from "../agent/agent-sdk-types.js";
import { getAgentStreamEventTurnId } from "../agent/agent-sdk-types.js";
import { InvocationLedger } from "./invocation-ledger.js";

export interface TurnInvocationAttribution {
  botId?: string;
  userId?: string | null;
  chatId?: string;
  threadId?: string | null;
  source?: string;
  invocationId?: string;
  messageId?: string;
}
export interface InvocationAccounting {
  beforeStart(agent: ManagedAgent, invocationId: string, options?: AgentRunOptions): Promise<void>;
  afterStart(agent: ManagedAgent, invocationId: string, turnId: string): Promise<void>;
  failed(
    invocationId: string,
    invokedProvider: boolean,
    stagedEvents?: readonly AgentStreamEvent[],
  ): Promise<void>;
}

function terminalStatus(event: AgentStreamEvent) {
  switch (event.type) {
    case "turn_completed":
      return "completed" as const;
    case "turn_failed":
      return "failed" as const;
    case "turn_canceled":
      return "canceled" as const;
    default:
      return null;
  }
}

function isInvocationEvent(event: AgentStreamEvent) {
  return (
    event.type === "turn_started" ||
    event.type === "usage_updated" ||
    terminalStatus(event) !== null
  );
}

/** Admission is awaited; event writes are ordered and flushed during daemon shutdown. */
export function createAgentInvocationAccounting(paseoHome: string, logger: Logger) {
  const ledger = new InvocationLedger(paseoHome);
  const active = new Map<
    string,
    {
      invocationId: string;
      turnId?: string;
      usage?: AgentUsage;
      staged: AgentManagerEvent[];
    }
  >();
  let manager: Pick<AgentManager, "subscribe" | "getAgent"> | undefined;
  let writes = Promise.resolve();
  let detach: (() => void) | undefined;
  const enqueue = (write: () => Promise<void>) => {
    writes = writes.then(write).catch(() => {
      logger.error("Unable to persist invocation usage update");
    });
  };
  const accounting: InvocationAccounting = {
    async beforeStart(agent, invocationId, options) {
      const context = options?.invocationAttribution;
      await ledger.begin({
        invocationId,
        agentId: agent.id,
        provider: agent.provider,
        ...(agent.persistence?.sessionId ? { sessionId: agent.persistence.sessionId } : {}),
        ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
        ...(context?.botId ? { botId: context.botId } : {}),
        ...(context?.userId ? { userId: context.userId } : {}),
        ...(context?.chatId ? { chatId: context.chatId } : {}),
        ...(context?.threadId ? { threadId: context.threadId } : {}),
      });
      active.set(agent.id, { invocationId, staged: [] });
    },
    async afterStart(agent, invocationId, turnId) {
      const current = active.get(agent.id);
      if (current?.invocationId === invocationId) {
        current.turnId = turnId;
        for (const event of current.staged.splice(0)) {
          if (event.type === "agent_stream" && getAgentStreamEventTurnId(event.event) === turnId)
            onEvent(event);
        }
      }
      await ledger.update(invocationId, {
        turnId,
        ...(agent.persistence?.sessionId ? { sessionId: agent.persistence.sessionId } : {}),
      });
    },
    async failed(invocationId, invokedProvider, stagedEvents = []) {
      let turnId: string | undefined;
      let sessionId: string | undefined;
      let usage: AgentUsage | undefined;
      for (const [agentId, current] of active) {
        if (current.invocationId !== invocationId) continue;
        active.delete(agentId);
        turnId = current.turnId;
        sessionId = manager?.getAgent(agentId)?.persistence?.sessionId;
        usage = current.usage;
        for (const event of stagedEvents) {
          if (event.type === "thread_started") sessionId = event.sessionId;
          if (
            turnId &&
            getAgentStreamEventTurnId(event) === turnId &&
            (event.type === "usage_updated" || event.type === "turn_completed")
          ) {
            usage = { ...usage, ...event.usage };
          }
        }
      }
      if (invokedProvider) {
        // Event writes already admitted before the failure must not race its terminal status.
        await writes;
        try {
          if (turnId || sessionId || usage) {
            await ledger.update(invocationId, { turnId, sessionId, usage });
          }
        } finally {
          await ledger.finish(invocationId, "failed", usage);
        }
      } else {
        await ledger.releaseAdmission(invocationId);
      }
    },
  };
  function onEvent(message: AgentManagerEvent) {
    if (message.type !== "agent_stream") return;
    const current = active.get(message.agentId);
    if (!current) return;
    const event = message.event;
    if (event.type === "thread_started") {
      enqueue(() => ledger.update(current.invocationId, { sessionId: event.sessionId }));
      return;
    }
    const turnId = getAgentStreamEventTurnId(event);
    if (!current.turnId) {
      if (isInvocationEvent(event)) {
        current.staged = [...current.staged.slice(-15), message];
      }
      return;
    }
    if (turnId && current.turnId && turnId !== current.turnId) return;
    if (event.type === "turn_started") {
      current.turnId = event.turnId;
      enqueue(() => ledger.update(current.invocationId, { turnId: event.turnId }));
    }
    if (event.type === "usage_updated" || event.type === "turn_completed") {
      current.usage = { ...current.usage, ...event.usage };
      enqueue(() => ledger.update(current.invocationId, { usage: current.usage }));
    }
    const terminal = terminalStatus(event);
    if (terminal) {
      active.delete(message.agentId);
      const sessionId = manager?.getAgent(message.agentId)?.persistence?.sessionId;
      if (sessionId) enqueue(() => ledger.update(current.invocationId, { sessionId }));
      enqueue(() => ledger.finish(current.invocationId, terminal, current.usage));
    }
  }
  return {
    accounting,
    ledger,
    attach(value: Pick<AgentManager, "subscribe" | "getAgent">) {
      manager = value;
      detach = value.subscribe(onEvent, { replayState: false });
    },
    async stop() {
      detach?.();
      await writes;
      for (const entry of active.values())
        await ledger.finish(entry.invocationId, "canceled", entry.usage);
      active.clear();
    },
  };
}
