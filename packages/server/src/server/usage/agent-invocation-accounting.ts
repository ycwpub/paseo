import type { Logger } from "pino";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import type {
  AgentRunOptions,
  AgentStreamEvent,
  AgentTurnStart,
} from "../agent/agent-sdk-types.js";
import { getAgentStreamEventTurnId } from "../agent/agent-sdk-types.js";
import { InvocationLedger } from "./invocation-ledger.js";
import { freezeAgentAccountingSample } from "./accounting-sample-freeze.js";
import { copyAgentStreamEvent } from "../agent/stream-metadata.js";
import type { UsageTaskType } from "@getpaseo/protocol/usage/usage-scope-messages";
import { taskAttribution, type ResolveUsageScopeMetadata } from "./usage-scope-attribution.js";

export interface TurnInvocationAttribution {
  botId?: string;
  userId?: string | null;
  chatId?: string;
  threadId?: string | null;
  source?: string;
  invocationId?: string;
  messageId?: string;
  taskId?: string;
  taskType?: UsageTaskType;
  taskName?: string;
}
export interface InvocationAccounting {
  beforeStart(agent: ManagedAgent, invocationId: string, options?: AgentRunOptions): Promise<void>;
  afterStart(
    agent: ManagedAgent,
    invocationId: string,
    turnId: string,
    metadata?: AgentTurnStart["invocationMetadata"],
  ): Promise<void>;
  failed(
    invocationId: string,
    invokedProvider: boolean,
    stagedEvents?: readonly AgentStreamEvent[],
  ): Promise<void>;
}
interface ActiveInvocation {
  agent: ManagedAgent;
  session: ManagedAgent["session"];
  invocationId: string;
  turnId?: string;
  sessionId?: string;
  threadStarted: boolean;
  acceptedSessionId?: string;
  associated: boolean;
  staged: AgentStreamEvent[];
  overflow: boolean;
}
const STAGED_EVENT_LIMIT = 64;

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
function freezeAccountingEvent(event: AgentStreamEvent): AgentStreamEvent {
  const snapshot = copyAgentStreamEvent(freezeAgentAccountingSample(event));
  if ("usage" in snapshot && snapshot.usage) snapshot.usage = { ...snapshot.usage };
  return snapshot;
}
function accountingTurnId(event: AgentStreamEvent): string | undefined {
  return (
    getAgentStreamEventTurnId(event) ??
    ("accountingSample" in event ? event.accountingSample?.turnId : undefined)
  );
}
function stagedTurnId(events: readonly AgentStreamEvent[]): string | undefined {
  const turns = new Set(events.map(accountingTurnId).filter((id) => id !== undefined));
  return turns.size === 1 ? [...turns][0] : undefined;
}
function belongsToTurn(event: AgentStreamEvent, turnId: string | undefined): boolean {
  const outerTurnId = accountingTurnId(event);
  if (outerTurnId && turnId && outerTurnId !== turnId) return false;
  return !(
    "accountingSample" in event &&
    event.accountingSample &&
    event.accountingSample.turnId !== turnId
  );
}
function hasReliableTerminalSample(
  events: readonly AgentStreamEvent[],
  turnId: string | undefined,
  sessionId: string | undefined,
): boolean {
  return (
    !!turnId &&
    events.some((event) => {
      if (!terminalStatus(event) || accountingTurnId(event) !== turnId) return false;
      const sample = "accountingSample" in event ? event.accountingSample : undefined;
      return (
        !!sample &&
        sample.observations.length > 0 &&
        sample.turnId === turnId &&
        !(sample.nativeSessionId && sessionId && sample.nativeSessionId !== sessionId)
      );
    })
  );
}

/** Admission is awaited; event writes are ordered and flushed during daemon shutdown. */
export function createAgentInvocationAccounting(
  paseoHome: string,
  logger: Logger,
  resolveMetadata?: ResolveUsageScopeMetadata,
) {
  const ledger = new InvocationLedger(paseoHome);
  const active = new Map<string, ActiveInvocation>();
  let manager: Pick<AgentManager, "subscribe" | "getAgent"> | undefined;
  let writes = Promise.resolve();
  let detach: (() => void) | undefined;
  const enqueue = (write: () => Promise<void>) => {
    writes = writes.then(write).catch(() => {
      logger.error("Unable to persist invocation usage update");
    });
  };
  const owns = (current: ActiveInvocation, agent = current.agent) => {
    const owner = manager?.getAgent(agent.id);
    return (
      active.get(agent.id) === current &&
      current.agent === agent &&
      agent.session === current.session &&
      (!manager || (current.session ? owner?.session === current.session : owner === agent))
    );
  };
  const accounting: InvocationAccounting = {
    async beforeStart(agent, invocationId, options) {
      const context = options?.invocationAttribution
        ? { ...options.invocationAttribution }
        : undefined;
      const model = agent.runtimeInfo?.model ?? agent.config?.model;
      const sessionId = agent.persistence?.sessionId;
      const task = taskAttribution(agent, context);
      const metadata = await resolveMetadata?.(agent, context).catch(() => {
        logger.warn("Unable to resolve formal usage attribution");
        return {};
      });
      await writes;
      await ledger.begin({
        invocationId,
        agentId: agent.id,
        provider: agent.provider,
        ...(sessionId ? { sessionId } : {}),
        ...(model ? { model } : {}),
        ...(agent.workspaceId ? { workspaceId: agent.workspaceId } : {}),
        ...(context?.botId ? { botId: context.botId } : {}),
        ...(context?.userId ? { userId: context.userId } : {}),
        ...(context?.chatId ? { chatId: context.chatId } : {}),
        ...(context?.threadId ? { threadId: context.threadId } : {}),
        ...metadata,
        ...task,
      });
      active.set(agent.id, {
        agent,
        session: agent.session,
        invocationId,
        sessionId,
        threadStarted: false,
        associated: false,
        staged: [],
        overflow: false,
      });
    },
    async afterStart(agent, invocationId, turnId, metadata) {
      const current = active.get(agent.id);
      if (!current || current.invocationId !== invocationId || !owns(current, agent)) return;
      current.turnId = turnId;
      const sessionId = current.threadStarted
        ? current.sessionId
        : (metadata?.sessionId ?? agent.persistence?.sessionId ?? current.sessionId);
      current.sessionId = sessionId;
      current.acceptedSessionId = current.threadStarted ? sessionId : metadata?.sessionId;
      await ledger.update(invocationId, {
        turnId,
        ...(metadata?.model ? { model: metadata.model } : {}),
        ...(sessionId ? { sessionId } : {}),
      });
      if (owns(current, agent)) {
        if (current.threadStarted && current.sessionId !== sessionId) {
          const queuedSessionId = current.sessionId;
          enqueue(() => ledger.update(invocationId, { sessionId: queuedSessionId }));
        }
        if (current.threadStarted) current.acceptedSessionId = current.sessionId;
        current.associated = true;
        if (current.overflow) enqueue(() => ledger.markCoverageUnknown(invocationId));
        for (const event of current.staged.splice(0))
          onEvent({ type: "agent_stream", agentId: agent.id, event });
      }
    },
    async failed(invocationId, invokedProvider, stagedEvents = []) {
      let turnId: string | undefined;
      let sessionId: string | undefined;
      const relevant = stagedEvents.filter(
        (event) => isInvocationEvent(event) || event.type === "thread_started",
      );
      let staged = relevant.slice(-STAGED_EVENT_LIMIT).map(freezeAccountingEvent);
      let overflow = relevant.length > STAGED_EVENT_LIMIT;
      for (const [agentId, current] of active) {
        if (current.invocationId !== invocationId) continue;
        active.delete(agentId);
        turnId = current.turnId;
        sessionId = current.sessionId ?? manager?.getAgent(agentId)?.persistence?.sessionId;
        staged = current.staged.concat(staged);
        overflow ||= current.overflow || staged.length > STAGED_EVENT_LIMIT;
        staged = staged.slice(-STAGED_EVENT_LIMIT);
      }
      for (const event of relevant)
        if (event.type === "thread_started") sessionId = event.sessionId;
      if (invokedProvider) {
        // Event writes already admitted before the failure must not race its terminal status.
        await writes;
        if (!turnId) {
          turnId = stagedTurnId(staged);
          if (!turnId) overflow = true;
        }
        try {
          if (turnId || sessionId) await ledger.update(invocationId, { turnId, sessionId });
        } finally {
          try {
            if (overflow || !hasReliableTerminalSample(staged, turnId, sessionId))
              await ledger.markCoverageUnknown(invocationId);
            if (turnId) await flushStaged(invocationId, staged, { turnId, sessionId });
          } finally {
            await ledger.finish(invocationId, "failed");
          }
        }
      } else {
        await ledger.releaseAdmission(invocationId);
      }
    },
  };
  async function persistSample(
    invocationId: string,
    event: AgentStreamEvent,
    association?: { turnId: string; sessionId?: string },
  ): Promise<void> {
    if (event.type === "usage_updated" && event.accountingUsageKind === "context-only") {
      await ledger.recordContextExclusion(invocationId, association);
      return;
    }
    if (
      "accountingSample" in event &&
      event.accountingSample &&
      (event.accountingSample.observations.length > 0 ||
        (event.accountingSample.auxiliaryObservations?.length ?? 0) > 0)
    ) {
      await ledger.recordSample(invocationId, event.accountingSample, association);
    } else if (event.type === "usage_updated" || terminalStatus(event)) {
      await ledger.markCoverageUnknown(invocationId);
    }
  }
  async function flushStaged(
    invocationId: string,
    events: readonly AgentStreamEvent[],
    association: { turnId: string; sessionId?: string },
  ): Promise<void> {
    for (const event of events)
      if (accountingTurnId(event) === association.turnId)
        await persistSample(invocationId, event, association);
  }
  function acceptThread(current: ActiveInvocation, sessionId: string): void {
    if (current.acceptedSessionId && sessionId !== current.acceptedSessionId) return;
    current.sessionId = sessionId;
    current.acceptedSessionId = sessionId;
    current.threadStarted = true;
    if (current.associated) enqueue(() => ledger.update(current.invocationId, { sessionId }));
  }
  function onEvent(message: AgentManagerEvent) {
    if (message.type !== "agent_stream") return;
    const current = active.get(message.agentId);
    if (!current || !owns(current)) return;
    // Freeze the provider's objects before staging or enqueueing any async write.
    if (!isInvocationEvent(message.event) && message.event.type !== "thread_started") return;
    const event = freezeAccountingEvent(message.event);
    const invocationId = current.invocationId;
    if (event.type === "thread_started") {
      acceptThread(current, event.sessionId);
      return;
    }
    if (!current.associated) {
      if (current.staged.length >= STAGED_EVENT_LIMIT) {
        current.staged.shift();
        current.overflow = true;
      }
      current.staged.push(event);
      return;
    }
    if (!belongsToTurn(event, current.turnId)) return;
    if (event.type === "turn_started") {
      return;
    }
    const terminal = terminalStatus(event);
    const turnId = current.turnId;
    const sessionId = terminal
      ? (current.sessionId ?? manager?.getAgent(message.agentId)?.persistence?.sessionId)
      : undefined;
    const capturedSessionId = current.sessionId;
    if (event.type === "usage_updated" || terminal)
      enqueue(async () => {
        if (terminal && !hasReliableTerminalSample([event], turnId, sessionId))
          await ledger.markCoverageUnknown(invocationId);
        await persistSample(
          invocationId,
          event,
          turnId ? { turnId, sessionId: capturedSessionId ?? sessionId } : undefined,
        );
      });
    if (terminal) {
      active.delete(message.agentId);
      if (sessionId) enqueue(() => ledger.update(invocationId, { sessionId }));
      enqueue(() => ledger.finish(invocationId, terminal));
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
      for (const entry of active.values()) {
        const turnId = entry.turnId ?? stagedTurnId(entry.staged);
        try {
          if (entry.overflow || !hasReliableTerminalSample(entry.staged, turnId, entry.sessionId))
            await ledger.markCoverageUnknown(entry.invocationId);
          if (turnId) {
            const association = { turnId, sessionId: entry.sessionId };
            await ledger.update(entry.invocationId, association);
            await flushStaged(entry.invocationId, entry.staged, association);
          }
        } finally {
          await ledger.finish(entry.invocationId, "canceled");
        }
      }
      active.clear();
    },
  };
}
