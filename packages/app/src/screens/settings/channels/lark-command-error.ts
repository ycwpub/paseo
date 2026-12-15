import { z } from "zod";

const ValidationIssuesSchema = z.array(
  z.object({
    code: z.string(),
    path: z.array(z.union([z.string(), z.number()])),
    maximum: z.number().optional(),
    minimum: z.number().optional(),
  }),
);
const FIELD_NAMES: Record<string, string> = {
  name: "配置名称",
  description: "描述",
  botId: "飞书机器人",
  command: "指令名",
  prompt: "自定义提示词",
  replySignature: "回答提示",
  target: "目标配置",
  cwd: "Project 路径",
  projectId: "Project",
  provider: "Provider",
  model: "模型",
  modeId: "权限级别",
  thinkingOptionId: "推理等级",
};

export function larkCommandErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason);
  if (message.trim().startsWith("[")) {
    let issues: unknown;
    try {
      issues = JSON.parse(message);
    } catch {
      issues = null;
    }
    const parsed = ValidationIssuesSchema.safeParse(issues);
    if (parsed.success && parsed.data.length > 0) {
      return parsed.data
        .map((issue) => {
          const field = FIELD_NAMES[String(issue.path.at(-1))] ?? "任务配置";
          if (issue.code === "too_big" && issue.maximum !== undefined)
            return `${field}不能超过 ${issue.maximum} 个字符`;
          if (issue.code === "too_small" && issue.minimum !== undefined)
            return `${field}至少需要 ${issue.minimum} 个字符`;
          return `${field}格式无效，请检查后重试`;
        })
        .join("；");
    }
  } else if (/[\u4e00-\u9fff]/u.test(message)) {
    return message;
  }
  return "指令任务操作失败，请重试；若仍失败，请检查主机连接和任务配置。";
}
