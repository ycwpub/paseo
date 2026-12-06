import { expect, test } from "vitest";
import { readLarkGroupTaskResult } from "./lark-group-task-result.js";

const result = (value: unknown) =>
  `回答正文\n<paseo_group_task_result>${JSON.stringify(value)}</paseo_group_task_result>`;

test("strips the task result from the delivered answer and accepts explicit completion", () => {
  expect(readLarkGroupTaskResult(result({ taskId: "task", status: "completed" }), "task")).toEqual({
    text: "回答正文",
    completed: true,
    error: null,
  });
});

test("keeps a preflight rejection visible even when the reply was sent", () => {
  expect(
    readLarkGroupTaskResult(
      result({ taskId: "task", status: "failed", reason: "ALARM_WORKFLOW_REJECTED：缺少工作项" }),
      "task",
    ),
  ).toEqual({
    text: "回答正文",
    completed: false,
    error: "ALARM_WORKFLOW_REJECTED：缺少工作项",
  });
});

test.each([
  "没有闭环证据",
  result({ taskId: "other", status: "completed" }),
  result({ taskId: "task", status: "completed", extra: true }),
  result({ taskId: "task", status: "failed" }),
  result({ taskId: "task", status: "waiting" }),
  "回答正文\n<paseo_group_task_result>{broken}</paseo_group_task_result>",
  `${result({ taskId: "task", status: "completed" })}\n还有正文`,
  '<paseo_group_task_result>{"taskId":"task","status":"completed"}</paseo_group_task_result>',
])("does not archive an answer without valid task completion evidence: %s", (text) => {
  expect(readLarkGroupTaskResult(text, "task").completed).toBe(false);
});

test("a recovered tool error does not override an explicit final success", () => {
  const text = `首次预检失败，补齐工作项后已完成。\n${result({ taskId: "task", status: "completed" })}`;
  expect(readLarkGroupTaskResult(text, "task").completed).toBe(true);
});
