import type { LarkTopicOwner } from "./lark-task-topic-claims.js";
import type { LarkIncomingMessage } from "./user-session/protocol/proto.js";

export const BOUND_AI_COMMAND = "ai";

/**
 * 严格识别话题内的 `/ai` 续聊指令。
 * 只匹配 `/ai` 本身或 `/ai 后续内容`，避免把 `/aixxx` 误判成 `/ai`。
 * 返回去掉指令前缀后的正文；不是 `/ai` 指令时返回 null。
 */
export function parseBoundAiCommand(content: string): string | null {
  const text = content.trimStart();
  const match = /^\/ai(?:\s+([\s\S]*))?$/iu.exec(text);
  if (!match) return null;
  return (match[1] ?? "").trim();
}

/**
 * 与 LarkTaskTopicClaims 的话题键、personalTaskTopicOwner 的 root 归一化保持一致。
 * 优先使用原始 payload 的各 root 字段（与任务 rawMessage 完全同源），再回退到解码后的
 * rootId/threadId，最后退化为当前消息 ID（私聊占位场景，这种键不会命中原任务话题）。
 */
export function boundAiTopicRootId(
  message: Pick<LarkIncomingMessage, "rootId" | "threadId" | "messageId"> & {
    raw?: unknown;
  },
): string {
  const raw =
    message.raw && typeof message.raw === "object" ? (message.raw as Record<string, unknown>) : {};
  return String(
    raw.rootId ||
      raw.root_id ||
      raw.rootMessageId ||
      raw.threadId ||
      raw.thread_id ||
      raw.threadIdStr ||
      message.rootId ||
      message.threadId ||
      message.messageId,
  );
}

export interface BoundAiTaskIdentityLike {
  read?: { type?: string; accountId?: string } | null;
}

export interface BoundAiTaskLike {
  id: string;
  agentId: string | null;
  chatId: string;
  identity?: BoundAiTaskIdentityLike | null;
}

export type BoundAiOwnerCheck =
  | { ok: true; agentId: string }
  | { ok: false; reason: "owner-mismatch" | "task-missing" | "task-mismatch" | "agent-missing" };

/**
 * 校验话题归属记录与任务存储一致，且任务属于当前个人账号/会话/话题并留有 Agent。
 * Agent 记录是否仍可复用由调用方结合 agentStorage / 归档策略判断。
 */
export function checkBoundAiOwner(input: {
  accountId: string;
  chatId: string;
  rootId: string;
  owner: LarkTopicOwner | null;
  task: BoundAiTaskLike | null | undefined;
}): BoundAiOwnerCheck {
  const { accountId, chatId, rootId, owner, task } = input;
  if (!owner || owner.accountId !== accountId || owner.chatId !== chatId || owner.rootId !== rootId)
    return { ok: false, reason: "owner-mismatch" };
  if (!task || task.id !== owner.taskId) return { ok: false, reason: "task-missing" };
  if (task.chatId !== chatId) return { ok: false, reason: "task-mismatch" };
  const read = task.identity?.read;
  if (read?.type !== "user" || read.accountId !== accountId)
    return { ok: false, reason: "task-mismatch" };
  if (!task.agentId) return { ok: false, reason: "agent-missing" };
  return { ok: true, agentId: task.agentId };
}
