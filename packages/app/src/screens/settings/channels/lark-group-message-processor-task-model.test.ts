import { describe, expect, test } from "vitest";
import { canPauseGroupProcessorTask } from "./lark-group-message-processor-task-model";

describe("group processor task pause selection", () => {
  test.each(["ai", "bash", undefined] as const)("allows pending %j tasks", (processingType) => {
    expect(canPauseGroupProcessorTask({ status: "pending", processingType })).toBe(true);
  });
  test("allows running Bash but not running AI or legacy tasks", () => {
    expect(canPauseGroupProcessorTask({ status: "running", processingType: "bash" })).toBe(true);
    expect(canPauseGroupProcessorTask({ status: "running", processingType: "ai" })).toBe(false);
    expect(canPauseGroupProcessorTask({ status: "running" })).toBe(false);
  });
  test.each(["paused", "completed", "failed", "skipped"] as const)("rejects %s tasks", (status) => {
    expect(canPauseGroupProcessorTask({ status, processingType: "bash" })).toBe(false);
  });
});
