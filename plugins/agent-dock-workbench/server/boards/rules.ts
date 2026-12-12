import type { BoardLive, BoardRule } from "../../shared/boards.js";
import { columnSpec } from "../../shared/boards.js";

export function activityTime(live: BoardLive): number {
  if (live.entityKind === "session") return Date.parse(live.lastMessageAt ?? live.updatedAt);
  if (live.taskState === "closed") return Date.parse(live.closedAt ?? live.updatedAt);
  return Date.parse(live.updatedAt);
}
function matchesScope(rule: BoardRule, live: BoardLive, now = Date.now()): boolean {
  if (
    live.entityKind === "note" ||
    !(rule.entityKinds?.length ? rule.entityKinds : ["task", "session"]).includes(live.entityKind)
  )
    return false;
  if (live.archived && !rule.includeArchived) return false;
  if (
    rule.updatedWithinHours &&
    (!Number.isFinite(activityTime(live)) ||
      now - activityTime(live) > rule.updatedWithinHours * 3_600_000)
  )
    return false;
  return matchesMetadata(rule, live) && matchesSource(rule, live);
}
function matchesMetadata(rule: BoardRule, live: BoardLive): boolean {
  if (rule.agentIds?.length && !rule.agentIds.includes(live.agentId ?? "")) return false;
  if (rule.providers?.length && !rule.providers.includes(live.provider ?? "")) return false;
  if (
    rule.cwdContains?.trim() &&
    !live.cwd?.toLowerCase().includes(rule.cwdContains.trim().toLowerCase())
  )
    return false;
  return true;
}
function matchesSource(rule: BoardRule, live: BoardLive): boolean {
  if (!rule.source?.trim()) return true;
  if (rule.source === "local") return live.source !== "lark";
  const source = live.source ?? (live.entityKind === "task" ? "assistant-task" : "local");
  return source === rule.source;
}
function matchesTaskState(rule: BoardRule, live: BoardLive): boolean {
  if (live.sessionState === "waiting_for_permission") {
    if (rule.sessionStates?.includes("waiting_for_permission")) return true;
    if (rule.taskStates?.length && !rule.taskStates.includes("needs_user")) return false;
  }
  if (rule.taskStates?.length) {
    let state: NonNullable<BoardRule["taskStates"]>[number] = live.taskState ?? "running";
    if (live.taskState === "closed") state = "closed";
    else if (live.plan) state = "plan";
    return rule.taskStates.includes(state);
  }
  return !rule.sessionStates?.length || rule.sessionStates.includes(live.sessionState ?? "");
}
export function matchesRule(rule: BoardRule, live: BoardLive, now = Date.now()): boolean {
  if (!matchesScope(rule, live, now)) return false;
  if (live.entityKind === "task") return matchesTaskState(rule, live);
  return rule.sessionStates?.length
    ? rule.sessionStates.includes(live.sessionState ?? "")
    : !rule.taskStates?.length;
}
export function visualState(live: BoardLive): string {
  if (live.entityKind === "note") return "note";
  if (live.taskState === "closed") return live.outcome === "cancelled" ? "user_stopped" : "done";
  if (live.plan) return "plan";
  if (live.sessionState === "waiting_for_permission") return "waiting_approval";
  if (live.taskState === "needs_user" || live.taskState === "review") return live.taskState;
  if (["failed", "error"].includes(live.sessionState ?? "")) return "failed";
  if (["starting", "running", "running_tool", "interrupting"].includes(live.sessionState ?? ""))
    return "running";
  if (live.sessionState === "thinking") return "thinking";
  if (live.taskState === "running") return "running";
  if (["completed", "idle"].includes(live.sessionState ?? "")) return "idle";
  if (live.sessionState === "stopped" || live.sessionState === "interrupted") return "user_stopped";
  return "idle";
}
export function templateColumns(template: "status" | "blank" | "project", cwds: string[] = []) {
  let specs;
  if (template === "status")
    specs = [
      {
        name: "需要你",
        color: "orange",
        rule: {
          taskStates: ["needs_user", "plan"],
          sessionStates: ["waiting_for_permission", "failed"],
        },
      },
      {
        name: "进行中",
        color: "blue",
        wipLimit: 8,
        rule: {
          taskStates: ["running"],
          sessionStates: ["starting", "thinking", "running_tool", "running", "interrupting"],
        },
        onDropAction: "start_plan",
      },
      {
        name: "待验收",
        color: "sky",
        rule: { entityKinds: ["task"], taskStates: ["review"] },
      },
      {
        name: "近期完成",
        color: "emerald",
        rule: {
          entityKinds: ["task"],
          taskStates: ["closed"],
          maxItems: 10,
        },
      },
      {
        name: "近期会话",
        color: "zinc",
        collapsed: true,
        rule: {
          entityKinds: ["session"],
          sessionStates: ["completed", "idle", "stopped", "interrupted"],
          updatedWithinHours: 24,
          maxItems: 12,
        },
      },
    ];
  else if (template === "blank")
    specs = [
      { name: "重点盯盘", color: "blue" },
      { name: "推进中", color: "amber" },
      { name: "已完成 / 暂存", color: "emerald" },
    ];
  else
    specs = [
      ...[...new Set(cwds.map((cwd) => cwd.trim()).filter(Boolean))].slice(0, 5).map((cwd, i) => ({
        name: cwd.split("/").findLast(Boolean) ?? cwd,
        color: ["blue", "sky", "amber", "emerald", "orange"][i],
        rule: { cwdContains: cwd, maxItems: 20 },
      })),
      { name: "自由关注", color: "zinc" },
    ];
  return specs.map((spec) => columnSpec.parse(spec));
}
