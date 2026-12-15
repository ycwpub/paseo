import type {
  UsageScopeQuery,
  UsageScopeReport,
} from "@getpaseo/protocol/usage/usage-scope-messages";

export type ScopeFilters = Pick<
  UsageScopeQuery,
  "projectId" | "botId" | "taskId" | "taskType" | "provider" | "model"
>;
export type Scope = UsageScopeReport["scope"];
export const scopeLabels = { project: "Project", bot: "机器人", task: "任务" } as const;
export const taskLabels = {
  agent: "Agent",
  "lark-command": "飞书指令",
  "personal-agent": "个人替身",
  "group-handler": "群处理器",
} as const;
export const periods = {
  today: "今天",
  "7d": "近 7 天",
  "30d": "近 30 天",
  month: "本月",
} as const;
export function localDateRange(period: keyof typeof periods, now = new Date()) {
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === "month") from.setDate(1);
  if (period === "7d") from.setDate(from.getDate() - 6);
  if (period === "30d") from.setDate(from.getDate() - 29);
  const to = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return { from: from.getTime(), to: to.getTime() };
}
function date(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new Error("请输入 YYYY-MM-DD 格式的本地日期");
  const [year, month, day] = value.split("-").map(Number);
  const result = new Date(year!, month! - 1, day!);
  if (result.getFullYear() !== year || result.getMonth() !== month! - 1 || result.getDate() !== day)
    throw new Error("日期不存在");
  return result;
}
export function parseScopeDateRange(fromText: string, toText: string) {
  const from = date(fromText),
    to = date(toText);
  if (from > to) throw new Error("开始日期不能晚于结束日期");
  to.setDate(to.getDate() + 1);
  return { from: from.getTime(), to: to.getTime() };
}
export function dateText(time: number) {
  const d = new Date(time);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
export function scopeRoute(serverId: string, filters: ScopeFilters) {
  let scope: Scope = "project";
  if (filters.taskId !== undefined) scope = "task";
  else if (filters.botId !== undefined) scope = "bot";
  return {
    pathname: "/settings/hosts/[serverId]/token-statistics" as const,
    params: {
      serverId,
      ...filters,
      scope,
    },
  };
}
export function objectLabel(object: UsageScopeReport["objects"]["tasks"][number]) {
  if (object.id === null) return "未知归属";
  return `${object.name ?? object.id}${object.taskType ? ` · ${taskLabels[object.taskType]}` : ""}`;
}
