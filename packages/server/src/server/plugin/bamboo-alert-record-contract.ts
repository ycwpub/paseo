import type { NormalizedLarkMessageEvent } from "../channels/lark/lark-message-format.js";

export const BAMBOO_RECORD_FIELDS = {
  uniqueId: "unique_id",
  resultId: "result_id",
  alarmRecordDetailId: "alarm_record_detail_id",
  taskId: "task_id",
  taskName: "task_name",
  taskTime: "task_time",
  bambooUrl: "bamboo_url",
  createdAt: "created_at",
  taskSql: "task_sql",
  taskResultNum: "task_result_num",
  taskResultObject: "task_result_object",
  status: "status",
  aiSessionId: "ai_session_id",
  extra: "extra",
  aiSummary: "ai_summary",
  aiResult: "ai_result",
  aiFinishedAt: "ai_finished_at",
  lastError: "last_error",
} as const;

export const BAMBOO_RECORD_STATUSES = [
  "init",
  "processing",
  "succeeded",
  "failed",
  "pending",
  "not_support",
] as const;

export type BambooRecordStatus = (typeof BAMBOO_RECORD_STATUSES)[number];

export interface BambooAlertRecordData {
  resultId: string;
  uniqueId: string;
  taskId: string;
  taskName: string;
  taskTime: string;
  bambooUrl: string;
  taskResultNum: string;
  extra: string;
}

export class BambooAlertMetadataError extends Error {
  constructor(
    public readonly reasonCode: "SINGLE_ALERT_SCOPE_INVALID" | "SINGLE_ALERT_METADATA_REQUIRED",
    detail: string,
  ) {
    super(`${reasonCode}: ${detail}`);
    this.name = "BambooAlertMetadataError";
  }
}

export function isPositiveBambooId(value: string): boolean {
  return /^[1-9]\d*$/u.test(value);
}

function consistentId(values: string[]): string {
  if (values.some((value) => !isPositiveBambooId(value)) || new Set(values).size > 1) {
    throw new BambooAlertMetadataError("SINGLE_ALERT_SCOPE_INVALID", "Conflicting or invalid ID");
  }
  return values[0] ?? "";
}

export function parseBambooResultUrl(value: string): {
  url: URL;
  resultId: string;
  ruleId: string;
} {
  let url: URL;
  try {
    url = new URL(value.replaceAll("&amp;", "&"));
  } catch {
    throw new BambooAlertMetadataError("SINGLE_ALERT_SCOPE_INVALID", "Invalid Bamboo result URL");
  }
  const validOrigin = url.protocol === "https:" && url.host === "bamboo.bytedance.net";
  const path = /^\/result-manage\/([^/]+)\/?$/u.exec(url.pathname);
  if (!validOrigin || !path || url.username || url.password) {
    throw new BambooAlertMetadataError("SINGLE_ALERT_SCOPE_INVALID", "Invalid Bamboo result URL");
  }
  const resultId = consistentId(url.searchParams.getAll("id"));
  if (!resultId) {
    throw new BambooAlertMetadataError("SINGLE_ALERT_SCOPE_INVALID", "Missing Bamboo result ID");
  }
  const ruleIds = url.searchParams.getAll("task_id");
  if (isPositiveBambooId(path[1]!)) ruleIds.push(path[1]!);
  return { url, resultId, ruleId: consistentId(ruleIds) };
}

function firstMatch(text: string, patterns: readonly RegExp[]): string {
  for (const pattern of patterns) {
    const match = pattern.exec(text)?.[1]?.trim();
    if (match) return match;
  }
  return "";
}

function eventTimestamp(event: NormalizedLarkMessageEvent): number | null {
  if (event.createTime === null) return null;
  return event.createTime < 10_000_000_000 ? event.createTime * 1000 : event.createTime;
}

export function normalizeBambooTaskName(value: string): string {
  return value
    .replace(/【已确认】|【已自动归因】|【已归因】/gu, "")
    .replace(/【[^】]*归因[^】]*】/gu, "")
    .replace(/【数据监控-bamboo-[^】]+】/giu, "")
    .replace(/【bamboo报警】|【bamboo通知】/giu, "")
    .replace(/已自动归因|自动归因|已归因|归因/gu, "")
    .replace(/bamboo报警|bamboo通知/giu, "")
    .replace(/^[\s:：\-—_]+|[\s:：\-—_]+$/gu, "")
    .trim();
}

export function normalizeBambooUniqueId(value: string): string {
  return value.trim().replace(/^result_id\s*[:=：]\s*/iu, "");
}

export function normalizeBambooTaskTime(value: unknown): string {
  if (typeof value !== "string") return "";
  const match =
    /(\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?)/u.exec(
      value,
    )?.[1] ?? "";
  if (!Number.isFinite(Date.parse(match))) return "";
  const calendarDate = match.slice(0, 10);
  const normalizedDate = new Date(`${calendarDate}T00:00:00Z`).toISOString().slice(0, 10);
  return calendarDate === normalizedDate ? match : "";
}

export function parseBambooAlertRecord(
  event: NormalizedLarkMessageEvent,
): BambooAlertRecordData | null {
  const urls = [
    ...event.text.matchAll(/https:\/\/bamboo\.bytedance\.net\/result-manage\/[^\s)"'<>]+/giu),
  ].map((match) => parseBambooResultUrl(match[0]));
  const resultIds = [...event.text.matchAll(/\bresult[_\s-]*id\s*[:=：]\s*([^\s"'<>*,]+)/giu)].map(
    (match) => match[1]!,
  );
  const resultId = consistentId([...resultIds, ...urls.map((scope) => scope.resultId)]);
  if (!resultId) return null;

  const rawTitle = firstMatch(event.text, [
    /(?:^|\n)\s*((?:【已确认】)?【数据监控-bamboo[^】]*】[^\n]*)/iu,
    /"title"\s*:\s*"([^"]+)"/iu,
    /<card\b[^>]*\btitle="([^"]+)"/iu,
    /(?:^|\n)\s*#+\s*([^\n]+)/u,
    /\btask_name\s*[:=：]\s*([^\n]+)/iu,
  ]);
  const timestamp = eventTimestamp(event);
  const messageSentAt = timestamp === null ? null : new Date(timestamp).toISOString();
  const taskTime = normalizeBambooTaskTime(
    firstMatch(event.text, [
      /告警时间\s*[:：]\s*([^\n]+)/iu,
      /\btask_time\s*[:=："'\s]+\s*([^\n]+)/iu,
    ]),
  );
  const bambooUrl = urls[0]?.url.href ?? "";
  const taskIds = [...event.text.matchAll(/\btask[_\s-]*id\s*[:=：]\s*([^\s"'<>*,&]+)/giu)].map(
    (match) => match[1]!,
  );
  const urlRuleIds = urls.map((scope) => scope.ruleId).filter(Boolean);
  const taskId = consistentId([...taskIds, ...urlRuleIds]);
  const taskResultNum = firstMatch(event.text, [
    /\btask_result_num\s*[:=："'\s]+\s*(\d+)/iu,
    /\bfalse_data_length\s*[:=："'\s]+\s*(\d+)/iu,
    /异常(?:数据)?(?:条数|数量|数)\s*[:：]?\s*(\d+)/iu,
    /异常数据\s*(\d+)\s*条/iu,
  ]);
  const topicId = event.threadId ?? event.rootMessageId;
  return {
    resultId,
    uniqueId: resultId,
    taskId,
    taskName: normalizeBambooTaskName(rawTitle),
    taskTime,
    bambooUrl,
    taskResultNum: taskResultNum || "0",
    extra: JSON.stringify({
      chat_id: event.chatId,
      group_id: event.chatId,
      message_id: event.messageId,
      message_text: event.text,
      topic_id: topicId,
      message_sent_at_ms: timestamp,
      message_sent_at: messageSentAt,
      raw_title: rawTitle,
      original_title: rawTitle,
      bamboo_check_time: taskTime || null,
    }),
  };
}

export function bambooMessageSentAtMs(extra: unknown): number | null {
  if (typeof extra !== "string" || !extra.trim()) return null;
  try {
    const parsed = JSON.parse(extra) as { message_sent_at_ms?: unknown };
    const value = Number(parsed.message_sent_at_ms);
    return Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}
