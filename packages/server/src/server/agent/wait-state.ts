import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import type { AgentWaitState } from "@getpaseo/protocol/messages";
import type { PendingForegroundRun } from "./agent-run-state.js";

interface WaitAgent {
  lifecycle: string;
  activeTurnId: string | null;
  pendingForegroundTurn?: Pick<PendingForegroundRun, "token" | "start" | "settled">;
  pendingPermissions: ReadonlyMap<string, AgentPermissionRequest>;
  waitState?: AgentWaitState | null;
  providerWait?: { subtype: NonNullable<AgentWaitState["subtype"]>; code?: string };
  runLiveness?: import("@getpaseo/protocol/agent-wait-state").AgentRunLiveness | null;
  modelLockWait?: { key: string; limit: number; since: number } | null;
  pendingPrompt?: { text: string; since: string; clientMessageId?: string } | null;
}
export interface ManagedWaitOverride {
  detail?: string;
}
interface TrackedWait {
  turnId: string | null;
  tools: Map<string, string>;
  canceled: boolean;
  key: string | null;
  value: AgentWaitState | null;
}
interface WaitEvent {
  type: string;
  turnId?: string;
  livenessEligible?: boolean;
  item?: { type: string; callId?: string; name?: string; status?: string };
}
function passiveWaitReason(agent: WaitAgent): "provider" | "queue" | null {
  const pending = agent.pendingForegroundTurn;
  const waitingForStart = Boolean(
    pending && pending.start.status === "pending" && !pending.settled,
  );
  switch (agent.lifecycle) {
    case "running":
      return waitingForStart || agent.activeTurnId ? "provider" : "queue";
    case "initializing":
      return "provider";
    case "idle":
    case "error":
      return waitingForStart ? "provider" : null;
    default:
      return null;
  }
}
function waitEvidence(
  agent: WaitAgent,
  reason: AgentWaitState["reason"],
  request: AgentPermissionRequest | undefined,
  tool: [string, string] | undefined,
  detail: string | undefined,
  managedWait: ManagedWaitOverride | undefined,
  lockWait: WaitAgent["modelLockWait"],
): { key: string; subtype: AgentWaitState["subtype"] } {
  const subtype =
    reason === "provider"
      ? (agent.providerWait?.subtype ?? (managedWait ? "capacity" : undefined))
      : undefined;
  const code = subtype ? (agent.providerWait?.code ?? (managedWait ? "ark-3004" : "")) : "";
  const lockKey = lockWait ? `:lock:${lockWait.key}:${lockWait.limit}:${lockWait.since}` : "";
  const key = `${reason}:${request?.id ?? tool?.[0] ?? ""}:${detail ?? ""}:${subtype ?? ""}:${code}${lockKey}`;
  return { key, subtype };
}
export class AgentWaitTracker {
  private readonly states = new WeakMap<WaitAgent, TrackedWait>();

  private state(agent: WaitAgent): TrackedWait {
    const pending = agent.pendingForegroundTurn;
    const turnId = pending && !pending.settled ? pending.token : agent.activeTurnId;
    let state = this.states.get(agent);
    if (!state || state.turnId !== turnId) {
      state = {
        turnId,
        tools: new Map(),
        canceled: false,
        key: null,
        value: null,
      };
      this.states.set(agent, state);
    }
    return state;
  }

  sync(
    agent: WaitAgent,
    now = Date.now(),
    managedWait?: ManagedWaitOverride,
  ): AgentWaitState | null {
    const passiveReason = passiveWaitReason(agent) ?? (managedWait ? "provider" : null);
    if (passiveReason === null) {
      this.states.delete(agent);
      return null;
    }
    const state = this.state(agent);
    if (state.canceled) return null;
    const request = agent.pendingPermissions.values().next().value;
    const tool = state.tools.entries().next().value;
    let reason: AgentWaitState["reason"] = passiveReason;
    if (request) reason = request.kind === "question" ? "question" : "permission";
    else if (tool) reason = "tool";
    let detail: string | undefined;
    if (request) detail = request.title || request.name;
    else if (tool) detail = tool[1];
    else if (reason === "provider") detail = managedWait?.detail;
    const lockWait = reason === "provider" ? (agent.modelLockWait ?? undefined) : undefined;
    const { key, subtype } = waitEvidence(
      agent,
      reason,
      request,
      tool,
      detail,
      managedWait,
      lockWait,
    );
    if (state.key !== key) {
      state.key = key;
      state.value = {
        reason,
        ...(subtype ? { subtype } : {}),
        ...(detail ? { detail: detail.slice(0, 160) } : {}),
        since: new Date(now).toISOString(),
        ...(lockWait
          ? {
              lockWait: {
                key: lockWait.key,
                limit: lockWait.limit,
                since: new Date(lockWait.since).toISOString(),
              },
            }
          : {}),
      };
    }
    return state.value;
  }

  event(agent: WaitAgent, event: WaitEvent, now = Date.now()): void {
    if (event.livenessEligible === false) return;
    if ("turnId" in event && event.turnId && event.turnId !== agent.activeTurnId) return;
    if (agent.lifecycle !== "running") return;
    const state = this.state(agent);
    if (event.type === "timeline" && event.item?.type === "tool_call" && event.item.callId) {
      const item = event.item;
      if (item.status === "running") state.tools.set(item.callId!, item.name ?? "");
      else state.tools.delete(item.callId!);
    }
    this.sync(agent, now);
  }

  cancel(agent: WaitAgent): void {
    const state = this.state(agent);
    state.canceled = true;
    state.tools.clear();
    state.key = null;
    state.value = null;
  }
}

const tracker = new AgentWaitTracker();
export function syncAgentWaitState(
  agent: WaitAgent,
  now?: number,
  managedWait?: ManagedWaitOverride,
): void {
  agent.waitState = tracker.sync(agent, now, managedWait);
}
export function updateAgentWaitEvent(
  agent: WaitAgent,
  event: WaitEvent,
  fromHistory = false,
  now?: number,
): boolean {
  if (
    fromHistory ||
    event.livenessEligible === false ||
    event.type === "turn_completed" ||
    event.type === "turn_failed" ||
    event.type === "turn_canceled"
  )
    return false;
  tracker.event(agent, event, now);
  const next = tracker.sync(agent, now);
  if (agent.waitState === next) return false;
  agent.waitState = next;
  return true;
}
export function clearCanceledAgentWait(agent: WaitAgent): void {
  tracker.cancel(agent);
  agent.waitState = null;
}
export function enrichAgentWaitPayload<T extends { id: string }>(
  payload: T,
  agent: Pick<WaitAgent, "waitState" | "runLiveness" | "pendingPrompt"> | null,
): T & {
  waitState: AgentWaitState | null;
  runLiveness?: WaitAgent["runLiveness"];
  pendingPrompt?: WaitAgent["pendingPrompt"];
} {
  return {
    ...payload,
    waitState: agent?.waitState ?? null,
    ...(agent?.runLiveness !== undefined ? { runLiveness: agent.runLiveness } : {}),
    ...(agent?.pendingPrompt ? { pendingPrompt: agent.pendingPrompt } : {}),
  };
}
