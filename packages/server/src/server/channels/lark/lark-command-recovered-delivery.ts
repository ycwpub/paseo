import { randomUUID } from "node:crypto";
import path from "node:path";
import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";
import type {
  AgentManager,
  AgentManagerEvent,
  AgentTimelineRow,
} from "../../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import { MODEL_FAILOVER_CONTINUATION_PROMPT } from "../../model-scenarios/lark-routing.js";
import type { LarkCommandRuntime } from "./lark-command-runtime.js";
import { commandIdentityKey } from "./lark-command-config.js";
import { commandRecoveryPending } from "./lark-command-recovery-state.js";

type PromptRow = Pick<AgentTimelineRow, "turnId" | "rejected"> & {
  item: Extract<AgentTimelineRow["item"], { type: "user_message" }>;
};

export interface CommandRecoveredChain {
  lastTurnId: string;
  originalText: string;
  recoveryCount: number;
}

function isModelFailoverContinuation(text: string): boolean {
  return text.trim() === MODEL_FAILOVER_CONTINUATION_PROMPT.trim();
}

export function commandRecoveredChain(
  executionId: string,
  rows: readonly Pick<AgentTimelineRow, "item" | "turnId" | "rejected">[],
): CommandRecoveredChain | null {
  const prompts = rows.filter((row): row is PromptRow => row.item.type === "user_message");
  const originals = prompts.filter(
    (row) => row.item.clientMessageId === `lark-command-${executionId}`,
  );
  if (originals.length !== 1) return null;
  const original = originals[0]!;
  if (!original.turnId || original.rejected) return null;
  let previous = original;
  let lastTurnId = original.turnId;
  const turns = new Set([original.turnId]);
  let recoveryCount = 0;
  for (const row of prompts.slice(prompts.indexOf(original) + 1)) {
    if (!row.turnId || row.rejected) return null;
    if (!row.item.clientMessageId && isModelFailoverContinuation(row.item.text)) {
      turns.add(row.turnId);
      previous = row;
      lastTurnId = row.turnId;
      continue;
    }
    const id = row.item.clientMessageId?.match(/^recovery-(.+)$/u)?.[1];
    if (!id || !row.item.text.startsWith(`[恢复记录 ${id}]\n[Paseo 系统断点续跑指令]\n`))
      return null;
    const parent = row.item.text.split("\n")[2]?.match(/^任务 (\S+) 于 \S+ 中断。/u)?.[1];
    const marker = "\n[原始请求]\n";
    if (!parent || !turns.has(parent) || !row.item.text.includes(marker)) return null;
    const source = row.item.text.slice(row.item.text.indexOf(marker) + marker.length);
    if (source !== original.item.text && source !== previous.item.text) return null;
    turns.add(row.turnId);
    previous = row;
    lastTurnId = row.turnId;
    recoveryCount += 1;
  }
  return {
    lastTurnId,
    originalText: original.item.text,
    recoveryCount,
  };
}

/** Build the continuation prompt stored as a recovery row on the existing Agent. */
export function buildCommandRecoveryPrompt(input: {
  id: string;
  interruptedTurnId: string;
  interruptedAt: string;
  attempt: number;
  originalText: string;
}): string {
  return [
    `[恢复记录 ${input.id}]`,
    "[Paseo 系统断点续跑指令]",
    `任务 ${input.interruptedTurnId} 于 ${input.interruptedAt} 中断。本次恢复 ${input.attempt}，触发方式：自动。请接着已有上下文继续当前任务，不要从头重新开始。`,
    "先核对工作区、git status/diff、文件、命令输出与会话上下文，确认已经完成的步骤和真正断点。",
    "严禁重复执行已完成的外部副作用：消息/邮件、发布、推送、删除覆写、写入型 API。",
    "目标已完成则只报告核对依据；尚未完成则从断点续做；副作用是否发生无法确认时，必须先向用户确认。",
    "[原始请求]",
    input.originalText,
  ].join("\n");
}

function commandAgentMatches(
  execution: LarkCommandExecution,
  record: Pick<StoredAgentRecord, "cwd" | "labels">,
): boolean {
  const { labels } = record;
  const config = execution.configurationSnapshot;
  if (
    labels.channel !== "lark" ||
    labels["lark.commandConfigId"] !== execution.configId ||
    labels["lark.commandIdentity"] !== commandIdentityKey(config) ||
    labels["lark.chatId"] !== execution.chatId ||
    !config.target.cwd ||
    path.resolve(record.cwd) !== path.resolve(config.target.cwd)
  )
    return false;
  try {
    const retention: unknown = JSON.parse(labels["lark.commandRetention"] ?? "null");
    return (
      !!retention &&
      typeof retention === "object" &&
      "projectId" in retention &&
      retention.projectId === config.target.projectId
    );
  } catch {
    return false;
  }
}

/** Active prompt rows prove ownership even when a reusable Agent has older command labels. */
export function commandRecoveredTurn(
  executionId: string,
  rows: readonly Pick<AgentTimelineRow, "item" | "turnId" | "rejected">[],
): string | null {
  return commandRecoveredChain(executionId, rows)?.lastTurnId ?? null;
}

export class LarkCommandRecoveredDelivery {
  private readonly resuming = new Set<string>();
  private readonly autoResumed = new Set<string>();
  constructor(
    private readonly host: {
      runtime: LarkCommandRuntime;
      manager: Pick<AgentManager, "getAgent" | "getTimelinePrompts" | "getLastAssistantMessage"> &
        Partial<Pick<AgentManager, "hasInFlightRun">>;
      getStoredAgent: AgentStorage["get"];
      resume?: (
        execution: LarkCommandExecution,
        input: { prompt: string; clientMessageId: string },
      ) => Promise<void>;
      report?: (error: unknown, execution: LarkCommandExecution) => void;
    },
  ) {}

  async start(): Promise<void> {
    for (const execution of this.host.runtime.store.listExecutions()) {
      if (!commandRecoveryPending(execution)) continue;
      await this.reconcile(execution.id);
      await this.autoResume(execution.id);
    }
  }

  private async autoResume(executionId: string): Promise<void> {
    if (!this.host.resume || this.resuming.has(executionId) || this.autoResumed.has(executionId))
      return;
    const execution = this.host.runtime.store.getExecution(executionId);
    if (!execution || !commandRecoveryPending(execution) || !execution.agentId) return;
    const agentId = execution.agentId;
    try {
      const live = this.host.manager.getAgent(agentId);
      if (
        (live && ["running", "initializing"].includes(live.lifecycle)) ||
        this.host.manager.hasInFlightRun?.(agentId)
      )
        return;
      const record = live ?? (await this.host.getStoredAgent(agentId));
      if (
        !record ||
        ("archivedAt" in record && record.archivedAt) ||
        !commandAgentMatches(execution, record)
      )
        return;
      if (record.lastTurnOutcome === "completed") return;
      const { rows } = await this.host.manager.getTimelinePrompts(agentId);
      const chain = commandRecoveredChain(execution.id, rows);
      if (!chain) return;
      const id = randomUUID();
      const prompt = buildCommandRecoveryPrompt({
        id,
        interruptedTurnId: chain.lastTurnId,
        interruptedAt: new Date().toISOString(),
        attempt: chain.recoveryCount + 1,
        originalText: chain.originalText,
      });
      this.resuming.add(executionId);
      try {
        await this.host.resume(execution, { prompt, clientMessageId: `recovery-${id}` });
        this.autoResumed.add(executionId);
      } finally {
        this.resuming.delete(executionId);
      }
    } catch (error) {
      this.host.report?.(error, execution);
    }
  }

  async handle(event: AgentManagerEvent): Promise<void> {
    let agentId: string;
    let completedTurnId: string | undefined;
    if (event.type === "agent_state") agentId = event.agent.id;
    else if (event.type === "agent_stream" && event.event.type === "turn_completed") {
      agentId = event.agentId;
      completedTurnId = event.event.turnId;
    } else return;
    for (const execution of this.host.runtime.store.listExecutions())
      if (execution.agentId === agentId && commandRecoveryPending(execution))
        await this.reconcile(execution.id, completedTurnId);
  }

  private async reconcile(executionId: string, completedTurnId?: string): Promise<void> {
    await this.host.runtime.recoverExecution(executionId, (execution) =>
      this.answer(execution, completedTurnId),
    );
  }

  private async answer(execution: LarkCommandExecution, completedTurnId?: string) {
    const agentId = execution.agentId!;
    const live = this.host.manager.getAgent(agentId);
    const record = live ?? (await this.host.getStoredAgent(agentId));
    if (
      !record ||
      record.lastTurnOutcome !== "completed" ||
      (live && !["idle", "closed"].includes(live.lifecycle))
    )
      return null;
    if (!commandAgentMatches(execution, record)) return null;
    // readPrompts excludes retired/rewound prompts and does not load or resume a provider.
    const { rows } = await this.host.manager.getTimelinePrompts(agentId);
    const turnId = commandRecoveredTurn(execution.id, rows);
    if (!turnId || (completedTurnId && turnId !== completedTurnId)) return null;
    const text = await this.host.manager.getLastAssistantMessage(agentId, turnId);
    return text?.trim() ? { agentId, text } : null;
  }
}
