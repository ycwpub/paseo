import type { LarkAnswerEvaluationRecord } from "./lark-answer-evaluation-service.js";
import type { LarkCardActionResult } from "./lark-transport-types.js";
import type { LarkVoiceSummaryJob, LarkVoiceSummaryStatus } from "./lark-voice-summary-service.js";

export function voiceSummarySource(answer: LarkAnswerEvaluationRecord) {
  return {
    agentId: answer.agentId,
    invocationId: answer.invocationId,
    turnId: answer.turnId,
    carrierId: answer.carrierId,
    botId: answer.source.botId,
    appId: answer.source.appId,
    chatId: answer.source.chatId,
    sourceMessageId: answer.source.messageId,
    answerMessageId: answer.delivery.messageId,
  };
}

export function canManageLarkVoiceSummary(
  job: LarkVoiceSummaryJob,
  answer: LarkAnswerEvaluationRecord | null,
  access: {
    botId: string;
    appId: string;
    enabled: boolean;
    operatorAuthorized: boolean;
    sourceRevoked: boolean;
    now: number;
  },
): boolean {
  const source = job.binding.source;
  if (!source || !answer || !access.enabled || !access.operatorAuthorized || access.sourceRevoked)
    return false;
  if (
    source.botId !== access.botId ||
    source.appId !== access.appId ||
    !job.binding.operator.openId ||
    job.binding.answerId !== answer.invocationId ||
    job.binding.actionId !== job.actionId ||
    job.actionId !== `voice:${answer.agentId}:${answer.invocationId}:${answer.turnId}` ||
    job.binding.expiresAt === undefined ||
    job.binding.expiresAt !== answer.policySnapshot.larkVoiceExpiresAt ||
    access.now >= job.binding.expiresAt
  )
    return false;
  return Object.entries(voiceSummarySource(answer)).every(
    ([key, value]) => source[key as keyof typeof source] === value,
  );
}

const STATUS_TEXT: Record<LarkVoiceSummaryStatus, string> = {
  registered: "语音任务已接纳",
  summarizing: "正在整理朗读摘要",
  synthesizing: "正在生成语音",
  encoding: "正在编码语音",
  unknown: "语音交付结果未知，请查询确认，不会重复发送",
  delivered: "已生成朗读摘要",
  cancelled: "语音任务已取消",
  failed: "语音任务失败",
  unavailable: "语音摘要能力不可用",
};

export function voiceSummaryCardResult(job: LarkVoiceSummaryJob | null): LarkCardActionResult {
  if (!job) return { toast: { type: "error", content: "语音任务不存在或能力不可用" } };
  const definite = job.status === "delivered" && Boolean(job.replyTarget);
  const failed =
    ["failed", "unavailable"].includes(job.status) || (job.status === "delivered" && !definite);
  let type: "info" | "error" | "success" = "info";
  if (failed) type = "error";
  if (definite) type = "success";
  let content = STATUS_TEXT[job.status];
  if (job.status === "delivered" && !definite) content = "语音交付结果未知";
  else if (job.status === "unavailable" && job.error === "preparation_unavailable")
    content = "摘要模型不可用，请检查主机的语音模型配置后重新生成";
  else if (job.status === "unavailable" && job.error === null)
    content = "语音合成未配置或未启用，请检查主机语音设置后重新生成";
  else if (job.status === "failed") content = "语音任务失败，可点击生成朗读摘要重试";
  return {
    toast: { type, content },
  };
}

/** Canonical ledger association is supplied by the authorized channel owner. */
export function projectLarkVoiceSummary(
  job: LarkVoiceSummaryJob,
  answer: LarkAnswerEvaluationRecord,
) {
  let errorCategory: "processing_failed" | "capability_unavailable" | null = null;
  if (job.status === "failed") errorCategory = "processing_failed";
  if (job.status === "unavailable") errorCategory = "capability_unavailable";
  return {
    actionId: job.actionId,
    source: voiceSummarySource(answer),
    status: job.status,
    errorCategory,
    updatedAt: job.updatedAt,
    replyMessageId: job.status === "delivered" ? job.replyTarget : null,
  };
}
