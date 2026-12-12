const labels: Record<string, string> = {
  field: "输入框 / 字段",
  purpose: "使用场景",
  agentName: "Agent",
  model: "模型",
  cwd: "工作目录",
  sessionTitle: "当前标题 / 主题",
  scheduleSummary: "定时规则与目标",
  boardName: "所属看板",
  columnName: "所属列",
  groupName: "飞书群聊",
  extra: "补充信息",
};
const lists: Record<string, string> = {
  cards: "关联卡片",
  sampleMessages: "期望命中的示例消息",
  negativeSamples: "不应命中的反向示例",
};
const strings = (value: unknown): string[] =>
  Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === "string")
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
export function formatAssistContext(context: Record<string, unknown> = {}, draft = ""): string {
  const lines: string[] = [];
  for (const [key, label] of Object.entries(labels)) {
    const value = context[key];
    if (typeof value === "string" && value.trim()) lines.push(`- ${label}：${value.trim()}`);
  }
  const variables = [
    ...new Set([
      ...strings(context.variables).map((variable) => variable.replace(/^\{\{|\}\}$/g, "")),
      ...(draft.match(/\{\{[^{}\n]+\}\}/g) ?? []).map((variable) => variable.slice(2, -2)),
    ]),
  ];
  if (variables.length)
    lines.push(
      `- 模板变量占位符（必须原样保留花括号与变量名）：${variables.map((variable) => `{{${variable}}}`).join("、")}`,
    );
  for (const [key, label] of Object.entries(lists)) {
    const values = strings(context[key]).slice(0, 12);
    if (values.length)
      lines.push(
        `- ${label}：\n${values.map((value, index) => `  ${index + 1}. ${value.slice(0, 300)}`).join("\n")}`,
      );
  }
  if (typeof context.botContext === "string" && context.botContext.trim())
    lines.push(
      `- 机器人配置上下文：\n${context.botContext
        .trim()
        .split("\n")
        .map((line) => `  ${line}`)
        .join("\n")}`,
    );
  const recent = Array.isArray(context.recentMessages)
    ? context.recentMessages.filter(isMessage).slice(-12)
    : [];
  if (recent.length)
    lines.push(
      `- 最近对话摘要：\n${recent.map((item) => `  - [${typeof item.role === "string" && item.role.trim() ? item.role.trim() : "消息"}] ${item.text.replace(/\s+/g, " ").trim().slice(0, 360)}`).join("\n")}`,
    );
  if (typeof context.maxChars === "number" && context.maxChars > 0)
    lines.push(`- 建议长度上限：不超过 ${context.maxChars} 字`);
  lines.push(...extraContext(context));
  return lines.join("\n").slice(0, 10000);
}
function extraContext(context: Record<string, unknown>): string[] {
  const lines: string[] = [];
  const known = new Set([
    ...Object.keys(labels),
    ...Object.keys(lists),
    "variables",
    "botContext",
    "recentMessages",
    "maxChars",
  ]);
  for (const [key, value] of Object.entries(context)) {
    if (known.has(key) || value === undefined || value === null || value === "") continue;
    const text = typeof value === "string" ? value.trim() : JSON.stringify(value);
    if (text && text !== "{}" && text !== "[]") lines.push(`- ${key}：${text.slice(0, 400)}`);
  }
  return lines;
}
function isMessage(value: unknown): value is { text: string; role?: unknown } {
  return Boolean(
    value &&
    typeof value === "object" &&
    "text" in value &&
    typeof value.text === "string" &&
    value.text.trim(),
  );
}
