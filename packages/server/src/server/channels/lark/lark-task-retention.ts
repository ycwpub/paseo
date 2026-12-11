import type { LarkChannelTarget } from "@getpaseo/protocol/messages";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import type { EffectiveArchivePolicy } from "../../project/project-auto-archive-service.js";
import { resolveLarkTargetProjectId } from "./lark-project-target.js";

interface TaskSettings {
  id: string;
  target: Pick<LarkChannelTarget, "projectId" | "cwd">;
  autoArchiveAgent: boolean;
  autoDeleteAgent?: boolean;
  autoArchiveDays?: number;
}

/** Reopening an archived task-owned workspace must mint a new conversation/workspace. */
export function isLarkTaskAgentReusable(record: StoredAgentRecord): boolean {
  return !(
    record.archivedAt &&
    record.workspaceId &&
    record.labels["lark.taskWorkspaceId"] === record.workspaceId
  );
}

interface RetentionInput {
  record: StoredAgentRecord;
  projectId: string;
  paseoHome: string;
  modes: TaskSettings[];
  processors: TaskSettings[];
  substituteTasks: Array<{ agentId: string | null; modeId: string }>;
  groupTasks: Array<{ agentId: string | null; processorId: string }>;
  bots?: TaskSettings[];
}

/** Durable creation labels win; legacy task associations must have a single owner. */
function resolveLarkTaskOwner(input: RetentionInput): [string, TaskSettings | undefined] | null {
  const { record, modes, processors } = input;
  const modeId = record.labels["lark.substituteModeId"];
  const processorId = record.labels["lark.groupProcessorId"];
  let owner: TaskSettings | undefined;
  let source: string;
  if (modeId || processorId) {
    if (modeId && processorId) return null;
    owner = modeId
      ? modes.find((mode) => mode.id === modeId)
      : processors.find((processor) => processor.id === processorId);
    source = modeId ? `lark:substitute:${modeId}` : `lark:processor:${processorId}`;
  } else {
    const owners = new Map<string, TaskSettings | undefined>();
    for (const task of input.substituteTasks) {
      if (task.agentId === record.id)
        owners.set(
          `lark:substitute:${task.modeId}`,
          modes.find((mode) => mode.id === task.modeId),
        );
    }
    for (const task of input.groupTasks) {
      if (task.agentId === record.id)
        owners.set(
          `lark:processor:${task.processorId}`,
          processors.find((processor) => processor.id === task.processorId),
        );
    }
    if (owners.size === 0 && record.labels.channel === "lark" && record.labels["lark.botId"]) {
      const botId = record.labels["lark.botId"];
      return [`lark:bot:${botId}`, input.bots?.find((bot) => bot.id === botId)];
    }
    if (owners.size !== 1) return null;
    [source, owner] = owners.entries().next().value!;
  }
  return [source, owner];
}

export function resolveLarkTaskRetentionPolicy(
  input: RetentionInput,
): EffectiveArchivePolicy | null {
  const resolved = resolveLarkTaskOwner(input);
  if (!resolved) return null;
  const [source, owner] = resolved;
  if (
    !owner ||
    resolveLarkTargetProjectId(owner.target as LarkChannelTarget, input.paseoHome) !==
      input.projectId
  )
    return null;
  if (owner.autoArchiveAgent && owner.autoDeleteAgent)
    throw new Error("自动归档与自动删除只能选择一个");
  if (!owner.autoArchiveAgent && !owner.autoDeleteAgent) return null;
  const days = owner.autoArchiveDays ?? 1;
  if (!Number.isSafeInteger(days) || days < 0) throw new Error("自动保留天数无效");
  return { enabled: true, days, action: owner.autoDeleteAgent ? "delete" : "archive", source };
}
