import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import {
  DAEMON_SHUTDOWN_CANCEL_REASON,
  classifyRecoveryOwner,
  latestRecoveryActivity,
  nativeLarkConfigSchema,
} from "@getpaseo/plugin";
import { z } from "zod";

export { DAEMON_SHUTDOWN_CANCEL_REASON, classifyRecoveryOwner, latestRecoveryActivity };

export const recoveryConfigSchema = z.object({
  mode: z.enum(["auto", "confirm", "off"]).default("auto"),
  windowMinutes: z.number().int().min(1).max(1440).default(15),
  maxAttempts: z.number().int().min(1).max(3).default(2),
  staggerMs: z.number().int().min(0).max(60000).default(3000),
  lark: nativeLarkConfigSchema.default(nativeLarkConfigSchema.parse({})),
});
export type RecoveryConfig = z.infer<typeof recoveryConfigSchema>;
export const recoveryTurnSchema = z.object({
  key: z.string(),
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  turnId: z.string(),
  root: z.string(),
  attempt: z.number().int().nonnegative(),
  startedAt: z.number(),
  lastActivityAt: z.number().optional(),
  prompt: z.string(),
  acceptedPrompt: z.string().optional(),
  owner: z.enum(["normal", "internal"]),
  origin: z.string(),
  outcome: z.enum(["open", "completed", "failed", "canceled", "interrupted"]),
  source: z.enum(["plugin", "native"]).default("plugin"),
});
export type RecoveryTurn = z.infer<typeof recoveryTurnSchema>;
export const recoveryRecordSchema = z.object({
  id: z.string(),
  key: z.string(),
  agentId: z.string(),
  workspaceId: z.string().nullable(),
  turnId: z.string(),
  root: z.string(),
  prompt: z.string(),
  acceptedPrompt: z.string().optional(),
  interruptedAt: z.number(),
  detectedAt: z.number(),
  attempt: z.number(),
  status: z.enum([
    "pending_confirm",
    "scheduled",
    "dispatching",
    "resumed",
    "dismissed",
    "skipped",
  ]),
  reason: z.string().nullable(),
  decision: z.enum(["auto", "human"]).nullable(),
  decidedAt: z.number().nullable(),
  recoveryTurnId: z.string().nullable(),
});
export type RecoveryRecord = z.infer<typeof recoveryRecordSchema>;
export const recoverySnapshotSchema = z.object({
  config: recoveryConfigSchema,
  records: z.array(recoveryRecordSchema),
  auditError: z.string().nullable(),
  limitations: z.array(z.string()),
});
export type RecoverySnapshot = z.infer<typeof recoverySnapshotSchema>;
export const recoveryGet = defineRpc({
  name: "recovery.get",
  input: z.object({}),
  output: recoverySnapshotSchema,
});
export const recoverySave = defineRpc({
  name: "recovery.save",
  input: recoveryConfigSchema.partial(),
  output: recoverySnapshotSchema,
});
export const recoveryAudit = defineRpc({
  name: "recovery.audit",
  input: z.object({}),
  output: recoverySnapshotSchema,
});
export const recoveryDecide = defineRpc({
  name: "recovery.decide",
  input: z.object({ id: z.string(), action: z.enum(["resume", "dismiss"]) }),
  output: recoverySnapshotSchema,
});
export const recoveryChanged = defineSubscription({
  name: "recovery.changed",
  input: z.object({}),
  event: recoverySnapshotSchema,
});
export function buildContinuationPrompt(record: RecoveryRecord, maxAttempts: number): string {
  return [
    "[Paseo 系统断点续跑指令]",
    `任务 ${record.turnId} 于 ${new Date(record.interruptedAt).toISOString()} 中断。本次恢复 ${
      record.attempt + 1
    }/${maxAttempts}，触发方式：${record.decision === "human" ? "用户确认" : "自动"}。`,
    "先核对工作区、git status/diff、文件、命令输出与会话上下文，确认已经完成的步骤和真正断点。",
    "严禁重复执行已完成的外部副作用：消息/邮件、发布、推送、删除覆写、写入型 API。",
    "目标已完成则只报告核对依据；尚未完成则从断点续做；副作用是否发生无法确认时，必须先向用户确认。",
    "[原始请求]",
    record.prompt || "原始请求未能读取，请先检查会话历史并向用户确认，不要盲目执行。",
  ].join("\n");
}
