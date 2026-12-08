import {
  MonthlyBudgetSchema,
  UsageDimensionSchema,
  UsageQuerySchema,
} from "@getpaseo/protocol/usage/usage-messages";

export const usageDimensions = UsageDimensionSchema.options;
export const filterLabels = {
  provider: "Provider",
  model: "模型",
  botId: "Bot",
  userId: "用户",
  workspaceId: "工作区",
  agentId: "Agent",
  sessionId: "会话",
};
export type UsageForm = ReturnType<typeof initialUsageForm>;

export function initialUsageForm() {
  const now = new Date();
  return {
    from: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString(),
    to: now.toISOString(),
    provider: "",
    model: "",
    botId: "",
    userId: "",
    workspaceId: "",
    agentId: "",
    sessionId: "",
    groupBy: "provider",
    rankBy: "totalCostUsd",
    rankLimit: "10",
  };
}

function utc(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)) {
    throw new Error("查询参数无效: 日期必须是 UTC ISO 时间 (Z)");
  }
  const date = new Date(value);
  // Date.parse normalizes impossible dates such as February 30.
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 19) !== value.slice(0, 19)) {
    throw new Error("查询参数无效: 日期不存在");
  }
  return date.getTime();
}

export function parseUsageForm(form: UsageForm) {
  const parsed = UsageQuerySchema.safeParse({
    from: utc(form.from.trim()),
    to: utc(form.to.trim()),
    ...Object.fromEntries(
      usageDimensions.flatMap((key) => (form[key].trim() ? [[key, form[key].trim()]] : [])),
    ),
    groupBy: form.groupBy.trim() ? form.groupBy.split(",").map((value) => value.trim()) : [],
    rankBy: form.rankBy.trim(),
    rankLimit: form.rankLimit.trim() ? Number(form.rankLimit) : NaN,
  });
  if (!parsed.success) throw new Error(`查询参数无效: ${parsed.error.issues[0].message}`);
  return parsed.data;
}

export function parseBudgetForm(amountUsd: string, thresholds: string) {
  const parsed = MonthlyBudgetSchema.safeParse({
    amountUsd: amountUsd.trim() ? Number(amountUsd) : NaN,
    thresholds: thresholds.trim()
      ? thresholds.split(",").map((value) => (value.trim() ? Number(value) : NaN))
      : [],
  });
  if (!parsed.success) throw new Error(`预算参数无效: ${parsed.error.issues[0].message}`);
  return parsed.data;
}

export function observedValue(value: number, observedRows: number): string {
  return observedRows > 0 ? String(value) : "未知";
}
