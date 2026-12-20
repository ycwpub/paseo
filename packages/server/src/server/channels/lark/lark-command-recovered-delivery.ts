import path from "node:path";
import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";
import type {
  AgentManager,
  AgentManagerEvent,
  AgentTimelineRow,
} from "../../agent/agent-manager.js";
import type { AgentStorage, StoredAgentRecord } from "../../agent/agent-storage.js";
import type { LarkCommandRuntime } from "./lark-command-runtime.js";
import { commandIdentityKey } from "./lark-command-config.js";
import { commandRecoveryPending } from "./lark-command-recovery-state.js";

type PromptRow = Pick<AgentTimelineRow, "turnId" | "rejected"> & {
  item: Extract<AgentTimelineRow["item"], { type: "user_message" }>;
};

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
  const prompts = rows.filter((row): row is PromptRow => row.item.type === "user_message");
  const originals = prompts.filter(
    (row) => row.item.clientMessageId === `lark-command-${executionId}`,
  );
  if (originals.length !== 1) return null;
  const original = originals[0]!;
  if (!original.turnId || original.rejected) return null;
  let previous = original;
  const turns = new Set([original.turnId]);
  for (const row of prompts.slice(prompts.indexOf(original) + 1)) {
    if (!row.turnId || row.rejected) return null;
    const id = row.item.clientMessageId?.match(/^recovery-(.+)$/u)?.[1];
    if (!id || !row.item.text.startsWith(`[恢复记录 ${id}]\n[Paseo 系统断点续跑指令]\n`))
      return null;
    const parent = row.item.text.split("\n")[2]?.match(/^任务 (\S+) 于 \S+ 中断。/u)?.[1];
    const marker = "\n[原始请求]\n";
    const source = row.item.text.slice(row.item.text.indexOf(marker) + marker.length);
    if (
      !parent ||
      !turns.has(parent) ||
      !row.item.text.includes(marker) ||
      (source !== original.item.text && source !== previous.item.text)
    )
      return null;
    turns.add(row.turnId);
    previous = row;
  }
  return previous.turnId ?? null;
}

export class LarkCommandRecoveredDelivery {
  constructor(
    private readonly host: {
      runtime: LarkCommandRuntime;
      manager: Pick<AgentManager, "getAgent" | "getTimelinePrompts" | "getLastAssistantMessage">;
      getStoredAgent: AgentStorage["get"];
    },
  ) {}

  async start(): Promise<void> {
    for (const execution of this.host.runtime.store.listExecutions())
      if (commandRecoveryPending(execution)) await this.reconcile(execution.id);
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
