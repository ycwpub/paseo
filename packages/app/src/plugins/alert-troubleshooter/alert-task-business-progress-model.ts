import type { AlertTaskBusinessProgress } from "@getpaseo/protocol/messages";

const LABELS = {
  evidence: "排查取证",
  publish_readback: "发布与回读",
  review: "独立审核",
  business_writeback: "业务写回",
  notification: "通知",
  final_verification: "最终核验",
} as const;
const STATUSES = {
  unknown: "未知 / 待核验",
  pending: "待处理",
  running: "进行中",
  succeeded: "已核验",
  failed: "失败",
};
const REASONS: Record<AlertTaskBusinessProgress["phases"][number]["reason"], string> = {
  original_binding_unknown: "原任务与产物的关联无法证明",
  artifact_missing_or_invalid: "原始凭据缺失或无效",
  recorded_evidence_verified: "原始排查结果结构已核验",
  recorded_readback_verified: "已记录的目标与正文回读哈希一致；未重新访问远端",
  recorded_review_verified: "原始审核结果与接受的审核阶段一致",
  recorded_close_verified: "原始关闭凭据已核验",
  recorded_final_verified: "原始最终汇总与报告一致",
  recorded_failure: "原始凭据记录失败",
  recorded_pending: "原始凭据记录尚待处理",
  recorded_binding_mismatch: "原始目标或结果绑定不一致",
  readback_unverified: "没有可核验的已记录回读",
  review_binding_unverified: "无法证明原始审核来源",
  prerequisites_unverified: "前置业务阶段尚未全部核验",
};
const ACTIONS: Record<AlertTaskBusinessProgress["nextAction"], string> = {
  verify_original_binding: "核验原任务、Workspace、认领和产物来源",
  verify_original_receipts: "核验原任务当前阻塞阶段的原始凭据",
  none: "无需继续处理",
  dispatch_required: "原工作流记录：等待派发",
  inspect_host_agent: "原工作流记录：核验原 Agent 状态",
  publish_required: "原工作流记录：等待发布",
  publication_required: "原工作流记录：等待发布修复",
  merge_published_result_required: "原工作流记录：等待合并已发布结果",
  review_required: "原工作流记录：等待独立审核",
  business_rework_required: "原工作流记录：等待业务返工",
  result_ready_to_close: "原工作流记录：等待业务关闭",
  close_repair_required: "原工作流记录：等待关闭修复",
  notification_repair_required: "原工作流记录：等待通知修复",
  verify_single_alert_required: "原工作流记录：等待单条最终核验",
  final_drain_required: "原工作流记录：等待最终排空核验",
  scope_confirmation_required: "原工作流记录：等待范围确认",
  handoff_required: "原工作流记录：等待交接",
};
export const safeLocalEvidencePath = (value: string) =>
  value.length <= 4096 &&
  !value.startsWith("/") &&
  !/^[a-z]:/iu.test(value) &&
  !value.includes("\\") &&
  [...value].every(
    (character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127,
  ) &&
  value.split("/").every((part) => part && part !== ".." && part !== ".");
export function businessProgressModel(progress?: AlertTaskBusinessProgress) {
  const noBlocker = progress ? "无" : "原任务关联待核验";
  return {
    task: progress
      ? ({
          pending: "待处理",
          paused: "已暂停",
          running: "执行中",
          queued: "排队中",
          failed: "失败",
          succeeded: "已完成",
          not_support: "不支持",
        }[progress.taskExecutionState] ?? "未知")
      : "未知",
    agent:
      progress?.agentExecutionState === "completed" ? "已结束（原排查阶段凭据）" : "未知 / 待核验",
    phases: (Object.keys(LABELS) as (keyof typeof LABELS)[]).map((name) => {
      const phase = progress?.phases.find((p) => p.phase === name);
      return {
        phase: name,
        label: LABELS[name],
        statusLabel: STATUSES[phase?.status ?? "unknown"],
        reason: REASONS[phase?.reason ?? "original_binding_unknown"],
        evidence: (phase?.evidence ?? []).filter((e) =>
          "url" in e
            ? /^https:\/\/[a-z0-9-]+\.(?:feishu\.cn|larksuite\.com|larkoffice\.com)\/wiki\/[a-zA-Z0-9_-]+$/u.test(
                e.url,
              )
            : Boolean(e.workspaceId) && safeLocalEvidencePath(e.relativePath),
        ),
      };
    }),
    blocker: progress?.blocker ? LABELS[progress.blocker] : noBlocker,
    action: `${ACTIONS[progress?.nextAction ?? "verify_original_binding"]}；此面板不会恢复、重放或重新认领`,
  };
}
