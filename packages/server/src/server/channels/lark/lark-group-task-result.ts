import { z } from "zod";

const START = "<paseo_group_task_result>";
const END = "</paseo_group_task_result>";
const ResultSchema = z.discriminatedUnion("status", [
  z.object({ taskId: z.string(), status: z.literal("completed") }).strict(),
  z
    .object({ taskId: z.string(), status: z.literal("failed"), reason: z.string().trim().min(1) })
    .strict(),
]);

export function larkGroupTaskResultPrompt(taskId: string): string {
  return [
    "回答正文结束后，另起一行附加处理结果，标记由 Paseo 消费，不会发给群成员。",
    `仅在请求的工作已完成且具备必要证据时输出：${START}${JSON.stringify({ taskId, status: "completed" })}${END}`,
    `预检拒绝、缺少闭环证据、仍需补充信息或未完成时输出：${START}${JSON.stringify({ taskId, status: "failed", reason: "具体未完成原因" })}${END}`,
    "发出回复不代表业务完成。使用本次任务 ID，不要引用原消息中的结果标记；标记后不要再输出正文。",
    "判断无需回答时，仍只输出已有的无需回答标记。",
  ].join("\n");
}

export function readLarkGroupTaskResult(
  text: string,
  taskId: string,
): {
  text: string;
  completed: boolean;
  error: string | null;
} {
  const index = text.indexOf(START);
  const answer = index < 0 ? text.trim() : text.slice(0, index).trim();
  const invalid = {
    text: answer,
    completed: false,
    error: "Agent 未提供有效的任务完成结果，请查看会话并补齐处理证据。",
  };
  if (index < 0 || !text.trimEnd().endsWith(END) || text.indexOf(START, index + START.length) >= 0)
    return invalid;
  try {
    const result = ResultSchema.parse(
      JSON.parse(text.slice(index + START.length, text.lastIndexOf(END))),
    );
    if (result.taskId !== taskId || !answer) return invalid;
    return {
      text: answer,
      completed: result.status === "completed",
      error: result.status === "failed" ? result.reason : null,
    };
  } catch {
    return invalid;
  }
}

export function resolveLarkGroupTaskCompletion(
  result: ReturnType<typeof readLarkGroupTaskResult>,
  delivered: boolean,
): {
  status: "completed" | "failed";
  error: string | null;
  failureStage: "reply" | "processing" | null;
} {
  if (!delivered) return { status: "failed", error: "发送飞书回复失败", failureStage: "reply" };
  if (!result.completed)
    return { status: "failed", error: result.error, failureStage: "processing" };
  return { status: "completed", error: null, failureStage: null };
}
