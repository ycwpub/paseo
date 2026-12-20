import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Logger } from "pino";
import { getParentAgentIdFromLabels, isLeaderModeEnabled } from "@getpaseo/protocol/agent-labels";
import { isSystemInjectedEnvelope } from "../agent/agent-prompt.js";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentPromptInput } from "../agent/agent-sdk-types.js";
import type { AgentStorage, StoredAgentRecord } from "../agent/agent-storage.js";
import {
  LEADER_PROMPT_INJECTED_METADATA_KEY,
  LEADER_TASK_LIMITS,
  LEADER_TASKS_METADATA_KEY,
  parseLeaderTasks,
  toLeaderTasksMetadataValue,
  trimLeaderTasks,
  truncateLeaderText,
  type LeaderTask,
  type LeaderTaskStatus,
} from "./types.js";
import { wrapLeaderPrompt } from "./leader-prompt.js";

type LeaderAgentManager = Pick<
  AgentManager,
  | "getAgent"
  | "listAgents"
  | "getLastAssistantMessage"
  | "setMetadata"
  | "subscribe"
  | "addPromptContextComposer"
  | "removePromptContextComposer"
>;

type LeaderAgentStorage = Pick<AgentStorage, "get">;

export interface LeaderServiceOptions {
  agentManager: LeaderAgentManager;
  agentStorage: LeaderAgentStorage;
  logger: Logger;
  now?: () => Date;
  newId?: () => string;
}

export interface LeaderDelegationInput {
  leaderAgentId: string;
  childAgentId: string;
  instruction?: string;
}

function isActiveStatus(status: LeaderTaskStatus): boolean {
  return status === "running" || status === "waiting_input";
}

function normalizeInstruction(instruction: string | undefined, fallback: string): string {
  const trimmed = instruction?.trim() ?? "";
  return truncateLeaderText(
    trimmed.length > 0 ? trimmed : fallback,
    LEADER_TASK_LIMITS.maxInstructionChars,
  );
}

function leaderTasks(agent: Pick<ManagedAgent, "metadata">): LeaderTask[] {
  return parseLeaderTasks(agent.metadata?.[LEADER_TASKS_METADATA_KEY]);
}

function statusForSnapshot(agent: ManagedAgent): LeaderTaskStatus {
  if (agent.pendingPermissions.size > 0) return "waiting_input";
  if (agent.lifecycle === "error" || agent.lifecycle === "closed") return "failed";
  if (agent.lifecycle === "running" || agent.lifecycle === "initializing") return "running";
  if (agent.lastTurnOutcome === "failed" || agent.lastTurnOutcome === "canceled") return "failed";
  if (agent.lastTurnOutcome === "completed") return "completed";
  return "running";
}

function statusForStoredRecord(record: StoredAgentRecord): LeaderTaskStatus | null {
  if (record.archivedAt) return "failed";
  if (record.lastStatus === "error") return "failed";
  if (record.lastTurnOutcome === "running") return "running";
  if (record.lastTurnOutcome === "failed" || record.lastTurnOutcome === "canceled") return "failed";
  if (record.lastTurnOutcome === "completed") return "completed";
  return null;
}

function failureMessageForRecord(record: StoredAgentRecord): string {
  if (record.archivedAt) return "子会话已归档";
  if (record.lastError)
    return truncateLeaderText(record.lastError, LEADER_TASK_LIMITS.maxResultChars);
  if (record.lastTurnOutcome === "canceled") return "任务已取消";
  if (record.lastTurnOutcome === "failed") return "子任务失败";
  return "子会话不可用";
}

function isLeaderAgent(agent: Pick<ManagedAgent, "labels">): boolean {
  return isLeaderModeEnabled(agent.labels);
}

function applyTaskUpdate(task: LeaderTask, update: Partial<LeaderTask>): LeaderTask {
  const next = { ...task, ...update };
  if (next.result === undefined) delete next.result;
  if (next.error === undefined) delete next.error;
  if (next.completedAt === undefined) delete next.completedAt;
  return next;
}

export class LeaderService {
  private readonly agentManager: LeaderAgentManager;
  private readonly agentStorage: LeaderAgentStorage;
  private readonly logger: Logger;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private unsubscribe: (() => void) | null = null;
  private readonly leaderQueues = new Map<string, Promise<void>>();
  private readonly seenLeaders = new Set<string>();
  private eventChain: Promise<void> = Promise.resolve();

  constructor(options: LeaderServiceOptions) {
    this.agentManager = options.agentManager;
    this.agentStorage = options.agentStorage;
    this.logger = options.logger.child({ module: "leader-service" });
    this.now = options.now ?? (() => new Date());
    this.newId = options.newId ?? randomUUID;
  }

  async start(): Promise<void> {
    if (this.unsubscribe) return;
    this.agentManager.addPromptContextComposer(this);
    this.unsubscribe = this.agentManager.subscribe((event) => this.enqueueEvent(event), {
      replayState: false,
    });
    for (const agent of this.agentManager.listAgents()) {
      if (!isLeaderAgent(agent)) continue;
      this.seenLeaders.add(agent.id);
      this.enqueue(() => this.reconcileLeader(agent.id));
    }
  }

  async stop(): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.agentManager.removePromptContextComposer(this);
    await this.eventChain;
  }

  async compose(agent: ManagedAgent, prompt: AgentPromptInput): Promise<AgentPromptInput> {
    if (!isLeaderAgent(agent)) return prompt;
    if (agent.metadata?.[LEADER_PROMPT_INJECTED_METADATA_KEY] === true) return prompt;
    if (typeof prompt === "string" && isSystemInjectedEnvelope(prompt)) return prompt;
    const wrapped = wrapLeaderPrompt(prompt);
    try {
      await this.agentManager.setMetadata(agent.id, {
        [LEADER_PROMPT_INJECTED_METADATA_KEY]: true,
      });
    } catch (error) {
      this.logger.warn({ err: error, agentId: agent.id }, "Failed to mark leader prompt injected");
    }
    return wrapped;
  }

  async recordCreateAgent(input: LeaderDelegationInput): Promise<void> {
    await this.recordTask(input, { requireParentOwnership: true });
  }

  async recordInstruction(input: LeaderDelegationInput): Promise<void> {
    await this.recordTask(input, { requireParentOwnership: false });
  }

  private async recordTask(
    input: LeaderDelegationInput,
    options: { requireParentOwnership: boolean },
  ): Promise<void> {
    try {
      const leader = this.agentManager.getAgent(input.leaderAgentId);
      if (!leader || !isLeaderAgent(leader)) return;
      if (input.childAgentId === input.leaderAgentId) return;
      const liveChild = this.agentManager.getAgent(input.childAgentId);
      const storedChild = liveChild ? null : await this.agentStorage.get(input.childAgentId);
      if (!liveChild && !storedChild) return;
      if (
        options.requireParentOwnership &&
        liveChild &&
        getParentAgentIdFromLabels(liveChild.labels) !== input.leaderAgentId
      ) {
        return;
      }
      await this.withLeaderLedger(input.leaderAgentId, async (tasks) => {
        const existing = tasks.find((task) => task.agentId === input.childAgentId);
        if (!existing && !(await this.isDescendant(input.leaderAgentId, input.childAgentId))) {
          return null;
        }
        const now = this.now().toISOString();
        const instruction = normalizeInstruction(input.instruction, "新子任务");
        if (existing) {
          if (existing.instructions[existing.instructions.length - 1] === instruction) {
            return null;
          }
          const instructions = [...existing.instructions, instruction].slice(
            -LEADER_TASK_LIMITS.maxInstructionsPerTask,
          );
          return tasks.map((task) =>
            task.id !== existing.id
              ? task
              : applyTaskUpdate(task, {
                  instructions,
                  status: liveChild?.pendingPermissions.size ? "waiting_input" : "running",
                  result: undefined,
                  error: undefined,
                  completedAt: undefined,
                  updatedAt: now,
                }),
          );
        }
        const childStatus = liveChild ? statusForSnapshot(liveChild) : "running";
        const result =
          liveChild && childStatus === "completed"
            ? await this.readLastAssistantResult(liveChild.id, "initial")
            : undefined;
        const task: LeaderTask = {
          id: this.newId(),
          agentId: input.childAgentId,
          instructions: [instruction],
          status: childStatus,
          ...(result ? { result } : {}),
          ...(childStatus === "failed" ? { error: liveChild?.lastError ?? "子会话不可用" } : {}),
          ...(childStatus === "completed" ? { completedAt: now } : {}),
          createdAt: now,
          updatedAt: now,
        };
        return [...tasks, task];
      });
    } catch (error) {
      this.logger.warn(
        { err: error, leaderAgentId: input.leaderAgentId, childAgentId: input.childAgentId },
        "Failed to record leader delegation",
      );
    }
  }

  private async isDescendant(leaderAgentId: string, targetAgentId: string): Promise<boolean> {
    let currentId = targetAgentId;
    const visited = new Set<string>();
    for (let depth = 0; depth < 8 && !visited.has(currentId); depth += 1) {
      visited.add(currentId);
      const live = this.agentManager.getAgent(currentId);
      const labels = live?.labels ?? (await this.agentStorage.get(currentId))?.labels;
      const parentId = getParentAgentIdFromLabels(labels);
      if (!parentId) return false;
      if (parentId === leaderAgentId) return true;
      currentId = parentId;
    }
    return false;
  }

  private enqueueEvent(event: AgentManagerEvent): void {
    this.enqueue(() => this.handleEvent(event));
  }

  private enqueue(action: () => Promise<void>): void {
    this.eventChain = this.eventChain
      .then(action)
      .catch((error) => this.logger.error({ err: error }, "Leader event handling failed"));
  }

  private async handleEvent(event: AgentManagerEvent): Promise<void> {
    if (event.type === "agent_state") {
      const agent = event.agent;
      if (isLeaderAgent(agent)) {
        if (!this.seenLeaders.has(agent.id)) {
          this.seenLeaders.add(agent.id);
          await this.reconcileLeader(agent.id);
        }
      } else if (this.seenLeaders.has(agent.id)) {
        this.seenLeaders.delete(agent.id);
      }
      await this.handleChildState(agent);
      return;
    }
    if (event.type === "agent_removed") {
      this.seenLeaders.delete(event.agentId);
      await this.markChildState(event.agentId, {
        status: "failed",
        error: "子会话已关闭",
      });
      return;
    }
    if (event.type === "agent_stream") {
      const stream = event.event;
      if (stream.type === "turn_completed") {
        await this.handleChildTurnCompleted(event.agentId, stream.turnId);
      } else if (stream.type === "turn_failed") {
        await this.markChildState(event.agentId, {
          status: "failed",
          error: truncateLeaderText(stream.error, LEADER_TASK_LIMITS.maxResultChars),
        });
      } else if (stream.type === "turn_canceled") {
        await this.markChildState(event.agentId, {
          status: "failed",
          error: `任务已取消：${stream.reason}`,
        });
      } else if (stream.type === "permission_requested") {
        await this.markChildState(event.agentId, { status: "waiting_input" });
      } else if (stream.type === "permission_resolved") {
        const child = this.agentManager.getAgent(event.agentId);
        if (child && child.pendingPermissions.size === 0) {
          await this.resumeWaitingTasks(event.agentId);
        }
      }
    }
  }

  private async handleChildState(agent: ManagedAgent): Promise<void> {
    const leaders = this.leadersTracking(agent.id);
    if (leaders.length === 0) return;
    for (const leader of leaders) {
      await this.withLeaderLedger(leader.id, (tasks) => {
        const task = tasks.find((entry) => entry.agentId === agent.id);
        if (!task || !isActiveStatus(task.status)) return null;
        const now = this.now().toISOString();
        if (agent.pendingPermissions.size > 0) {
          if (task.status === "waiting_input") return null;
          return tasks.map((entry) =>
            entry.id === task.id ? { ...entry, status: "waiting_input", updatedAt: now } : entry,
          );
        }
        if (agent.lifecycle === "error" || agent.lifecycle === "closed") {
          const error =
            agent.lifecycle === "error"
              ? truncateLeaderText(
                  agent.lastError ?? "子任务失败",
                  LEADER_TASK_LIMITS.maxResultChars,
                )
              : "子会话已关闭";
          return tasks.map((entry) =>
            entry.id === task.id
              ? {
                  ...entry,
                  status: "failed",
                  error,
                  completedAt: now,
                  updatedAt: now,
                }
              : entry,
          );
        }
        if (task.status === "waiting_input") {
          return tasks.map((entry) =>
            entry.id === task.id ? { ...entry, status: "running", updatedAt: now } : entry,
          );
        }
        if (agent.lifecycle === "idle" && agent.lastTurnOutcome === "canceled") {
          return tasks.map((entry) =>
            entry.id === task.id
              ? {
                  ...entry,
                  status: "failed",
                  error: "任务已取消",
                  completedAt: now,
                  updatedAt: now,
                }
              : entry,
          );
        }
        return null;
      });
    }
  }

  private async handleChildTurnCompleted(agentId: string, turnId?: string): Promise<void> {
    const leaders = this.leadersTracking(agentId);
    if (leaders.length === 0) return;
    const result = await this.readLastAssistantResult(agentId, "subagent", turnId);
    for (const leader of leaders) {
      await this.withLeaderLedger(leader.id, (tasks) => {
        const task = tasks.find((entry) => entry.agentId === agentId);
        if (!task) return null;
        const now = this.now().toISOString();
        return tasks.map((entry) =>
          entry.id === task.id
            ? applyTaskUpdate(entry, {
                status: "completed",
                ...(result ? { result } : { result: undefined }),
                error: undefined,
                completedAt: now,
                updatedAt: now,
              })
            : entry,
        );
      });
    }
  }

  private async markChildState(
    agentId: string,
    update: { status: LeaderTaskStatus; error?: string },
  ): Promise<void> {
    const leaders = this.leadersTracking(agentId);
    if (leaders.length === 0) return;
    for (const leader of leaders) {
      await this.withLeaderLedger(leader.id, (tasks) => {
        const task = tasks.find((entry) => entry.agentId === agentId);
        if (!task || !isActiveStatus(task.status) || task.status === update.status) return null;
        const now = this.now().toISOString();
        const terminal = !isActiveStatus(update.status);
        return tasks.map((entry) =>
          entry.id === task.id
            ? {
                ...entry,
                status: update.status,
                ...(update.error ? { error: update.error } : {}),
                ...(terminal ? { completedAt: now } : {}),
                updatedAt: now,
              }
            : entry,
        );
      });
    }
  }

  private async resumeWaitingTasks(agentId: string): Promise<void> {
    const leaders = this.leadersTracking(agentId);
    if (leaders.length === 0) return;
    for (const leader of leaders) {
      await this.withLeaderLedger(leader.id, (tasks) => {
        const task = tasks.find((entry) => entry.agentId === agentId);
        if (!task || task.status !== "waiting_input") return null;
        const now = this.now().toISOString();
        return tasks.map((entry) =>
          entry.id === task.id ? { ...entry, status: "running", updatedAt: now } : entry,
        );
      });
    }
  }

  private leadersTracking(childAgentId: string): ManagedAgent[] {
    return this.agentManager
      .listAgents()
      .filter(
        (agent) =>
          isLeaderAgent(agent) && leaderTasks(agent).some((task) => task.agentId === childAgentId),
      );
  }

  private async reconcileLeader(leaderAgentId: string): Promise<void> {
    const leader = this.agentManager.getAgent(leaderAgentId);
    if (!leader || !isLeaderAgent(leader)) return;
    await this.withLeaderLedger(leaderAgentId, async (tasks) => {
      let changed = false;
      const next: LeaderTask[] = [];
      for (const task of tasks) {
        const outcome = await this.reconcileTask(task);
        if (outcome.changed) changed = true;
        next.push(outcome.task);
      }
      return changed ? next : null;
    });
  }

  private async reconcileTask(task: LeaderTask): Promise<{ task: LeaderTask; changed: boolean }> {
    const now = this.now().toISOString();
    const liveChild = this.agentManager.getAgent(task.agentId);
    const storedChild = liveChild ? null : await this.agentStorage.get(task.agentId);
    if (!liveChild && !storedChild) {
      if (!isActiveStatus(task.status)) return { task, changed: false };
      return {
        task: {
          ...task,
          status: "failed",
          error: "子会话不存在或已被删除",
          completedAt: now,
          updatedAt: now,
        },
        changed: true,
      };
    }
    if (storedChild) return this.reconcileStoredTask(task, storedChild, now);
    return this.reconcileLiveTask(task, liveChild!, now);
  }

  private reconcileStoredTask(
    task: LeaderTask,
    record: StoredAgentRecord,
    now: string,
  ): { task: LeaderTask; changed: boolean } {
    const status = statusForStoredRecord(record);
    if (!status || !isActiveStatus(task.status) || status === task.status) {
      return { task, changed: false };
    }
    const terminal = !isActiveStatus(status);
    return {
      task: {
        ...task,
        status,
        ...(status === "failed" ? { error: failureMessageForRecord(record) } : {}),
        ...(terminal ? { completedAt: now } : {}),
        updatedAt: now,
      },
      changed: true,
    };
  }

  private async reconcileLiveTask(
    task: LeaderTask,
    child: ManagedAgent,
    now: string,
  ): Promise<{ task: LeaderTask; changed: boolean }> {
    if (!isActiveStatus(task.status)) return { task, changed: false };
    if (child.pendingPermissions.size > 0 && task.status !== "waiting_input") {
      return { task: { ...task, status: "waiting_input", updatedAt: now }, changed: true };
    }
    if (
      child.pendingPermissions.size === 0 &&
      task.status === "waiting_input" &&
      (child.lifecycle === "running" || child.lifecycle === "initializing")
    ) {
      return { task: { ...task, status: "running", updatedAt: now }, changed: true };
    }
    if (child.lifecycle === "error" || child.lifecycle === "closed") {
      return {
        task: {
          ...task,
          status: "failed",
          error:
            child.lifecycle === "error"
              ? truncateLeaderText(
                  child.lastError ?? "子任务失败",
                  LEADER_TASK_LIMITS.maxResultChars,
                )
              : "子会话已关闭",
          completedAt: now,
          updatedAt: now,
        },
        changed: true,
      };
    }
    if (child.lifecycle === "idle" && child.lastTurnOutcome === "completed") {
      const result = await this.readLastAssistantResult(child.id, "reconcile");
      return {
        task: applyTaskUpdate(task, {
          status: "completed",
          ...(result ? { result } : { result: undefined }),
          error: undefined,
          completedAt: now,
          updatedAt: now,
        }),
        changed: true,
      };
    }
    if (child.lifecycle === "idle" && child.lastTurnOutcome === "canceled") {
      return {
        task: {
          ...task,
          status: "failed",
          error: "任务已取消",
          completedAt: now,
          updatedAt: now,
        },
        changed: true,
      };
    }
    return { task, changed: false };
  }

  private async readLastAssistantResult(
    agentId: string,
    context: string,
    turnId?: string,
  ): Promise<string | undefined> {
    try {
      const message = await this.agentManager.getLastAssistantMessage(agentId, turnId);
      const trimmed = message?.trim();
      return trimmed ? truncateLeaderText(trimmed, LEADER_TASK_LIMITS.maxResultChars) : undefined;
    } catch (error) {
      this.logger.warn({ err: error, agentId }, `Failed to read ${context} result`);
      return undefined;
    }
  }

  private async withLeaderLedger(
    leaderAgentId: string,
    mutate: (tasks: LeaderTask[]) => LeaderTask[] | null | Promise<LeaderTask[] | null>,
  ): Promise<void> {
    const previous = this.leaderQueues.get(leaderAgentId) ?? Promise.resolve();
    const next = previous
      .catch(() => undefined)
      .then(async () => {
        const leader = this.agentManager.getAgent(leaderAgentId);
        if (!leader) return undefined;
        const current = leaderTasks(leader);
        const mutated = await mutate(current);
        if (!mutated) return undefined;
        const trimmed = trimLeaderTasks(mutated);
        if (isDeepStrictEqual(current, trimmed)) return undefined;
        await this.agentManager.setMetadata(leaderAgentId, {
          [LEADER_TASKS_METADATA_KEY]: toLeaderTasksMetadataValue(trimmed),
        });
        return undefined;
      })
      .catch((error) =>
        this.logger.warn({ err: error, leaderAgentId }, "Failed to update leader task ledger"),
      );
    this.leaderQueues.set(leaderAgentId, next);
    await next;
    if (this.leaderQueues.get(leaderAgentId) === next) {
      this.leaderQueues.delete(leaderAgentId);
    }
  }
}
