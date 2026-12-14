import { z } from "zod";
import type { StoredAgentRecord } from "../../agent/agent-storage.js";
import type { EffectiveArchivePolicy } from "../../project/project-auto-archive-service.js";
import type { LarkCommandExecution } from "@getpaseo/protocol/channel/lark/command-types";
import { commandRecoveryPending } from "./lark-command-recovery-state.js";

const RetentionSchema = z.object({
  projectId: z.string().min(1),
  autoArchiveAgent: z.boolean(),
  autoDeleteAgent: z.boolean(),
  autoArchiveDays: z.number().int().nonnegative(),
});
export function commandRetention(
  record: StoredAgentRecord,
  projectId: string,
): EffectiveArchivePolicy | null {
  let raw: unknown;
  try {
    raw = JSON.parse(record.labels["lark.commandRetention"] ?? "null");
  } catch {
    return null;
  }
  const parsed = RetentionSchema.safeParse(raw);
  if (!parsed.success) return null;
  const snapshot = parsed.data;
  if (snapshot.projectId !== projectId || snapshot.autoArchiveAgent === snapshot.autoDeleteAgent)
    return null;
  return {
    enabled: true,
    days: snapshot.autoArchiveDays,
    action: snapshot.autoDeleteAgent ? "delete" : "archive",
    source: `lark:command:${record.labels["lark.commandConfigId"]}`,
  };
}
export function commandArchiveProtected(
  executions: LarkCommandExecution[],
  agentId: string,
): boolean {
  return executions.some(
    (execution) =>
      execution.agentId === agentId &&
      (commandRecoveryPending(execution) ||
        ["pending", "running", "paused", "failed"].includes(execution.status) ||
        ["sending", "unknown"].includes(execution.identityDelivery?.status ?? "")),
  );
}
