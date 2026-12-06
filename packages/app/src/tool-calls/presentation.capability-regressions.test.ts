import { expect, it } from "vitest";
import { buildToolCallPresentation } from "./presentation";

it.each([
  { status: "executing" as const, approved: undefined, expected: "pending" },
  { status: "running" as const, approved: undefined, expected: "pending" },
  { status: "completed" as const, approved: true, expected: "approved" },
  { status: "completed" as const, approved: false, expected: "rejected" },
  { status: "canceled" as const, approved: true, expected: "canceled" },
  { status: "completed" as const, approved: undefined, expected: undefined },
])(
  "preserves a plan's outcome for $status with approval $approved",
  ({ status, approved, expected }) => {
    const presentation = buildToolCallPresentation({
      toolName: "ExitPlanMode",
      status,
      error: null,
      detail: { type: "plan", text: "Run the regression tests" },
      metadata: { approved },
      resolveIcon: () => () => null,
    });
    expect(presentation.planOutcome).toBe(expected);
    expect(presentation.detail).toEqual({ type: "plan", text: "Run the regression tests" });
  },
);
