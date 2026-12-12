import type { TraceEvent } from "./trace.js";

export function block(value: unknown): string {
  const body = typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "null");
  const runs = body.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
  return `${fence}\n${body}\n${fence}`;
}
export function traceSummary(events: TraceEvent[]) {
  const tools = events.filter((event) => event.item.type === "tool_call");
  const errors = events.filter((event) => event.item.type === "error");
  return {
    exportedEventCount: events.length,
    turnCount: new Set(events.map((event) => event.turnId ?? event.item.turnId).filter(Boolean))
      .size,
    toolCallCount: tools.length,
    failedToolCallCount: tools.filter((event) => event.item.status === "failed").length,
    errorCount: errors.length,
    errors: errors.slice(0, 50).map((event) => ({
      seq: event.seq,
      timestamp: event.timestamp,
      code: event.item.code,
      message: event.item.message,
    })),
  };
}
const roles: Record<string, string> = {
  user_message: "用户",
  assistant_message: "助手",
  reasoning: "推理",
  tool_call: "工具调用",
  error: "错误",
  permission_request: "权限请求",
  timeline_rewind: "历史回退",
};
export function eventMarkdown(event: TraceEvent, lang: "zh" | "en" = "zh"): string[] {
  const bi = (zh: string, en: string) => (lang === "en" ? en : zh);
  const english: Record<string, string> = {
    user_message: "User",
    assistant_message: "Assistant",
    reasoning: "Reasoning",
    tool_call: "Tool Call",
    error: "Error",
    permission_request: "Permission Request",
    timeline_rewind: "Timeline Rewind",
  };
  const kind = String(event.item.type ?? "event"),
    role = lang === "en" ? (english[kind] ?? "Activity") : (roles[kind] ?? "活动");
  const heading = `### ${event.seq} · ${role}`;
  const lines = [heading];
  if (event.timestamp) lines.push(`${bi("时间", "Time")}: ${block(event.timestamp)}`);
  if (typeof event.item.text === "string") {
    if (kind === "reasoning")
      lines.push(
        `<details><summary>${bi("推理", "Reasoning")} · ${event.item.text.length} ${bi("字", "characters")}</summary>`,
        "",
        block(event.item.text),
        "",
        "</details>",
      );
    else lines.push(block(event.item.text));
  }
  if (kind === "tool_call")
    lines.push(
      bi("工具详情", "Tool Details"),
      block({
        name: event.item.name,
        status: event.item.status,
        detail: event.item.detail,
        error: event.item.error,
      }),
    );
  if (event.item.attachments)
    lines.push(
      bi(
        "附件（仅展示实际记录，不读取附件文件）",
        "Attachments (recorded references only; files are not read)",
      ),
      block(event.item.attachments),
    );
  lines.push(
    `<details><summary>${bi("完整 canonical 记录", "Complete Canonical Record")}</summary>`,
    "",
    block(event),
    "",
    "</details>",
  );
  return lines;
}
