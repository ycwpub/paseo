import type {
  LarkGroupMessageProcessorTaskFailureStage,
  LarkGroupMessageProcessorTaskSource,
  LarkGroupMessageProcessorTaskStatus,
} from "@getpaseo/protocol/messages";

export function larkGroupMessageProcessorFailureStageLabel(
  stage: LarkGroupMessageProcessorTaskFailureStage | null,
  status: LarkGroupMessageProcessorTaskStatus,
  source: LarkGroupMessageProcessorTaskSource,
): string {
  switch (stage) {
    case "listener":
      return "消息监听";
    case "scan":
      return "群消息扫描";
    case "context":
      return "上下文读取";
    case "processing":
      return "Agent 处理";
    case "reply":
      return "飞书回复";
    default:
      if (status === "skipped") return source === "listener" ? "消息监听" : "群消息扫描";
      return "任务处理";
  }
}
