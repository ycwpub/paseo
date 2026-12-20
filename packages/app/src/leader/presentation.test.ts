import { beforeAll, describe, expect, it } from "vitest";
import type { LeaderTask } from "@getpaseo/protocol/leader";
import { i18n } from "@/i18n/i18next";
import {
  buildLeaderTasksPillPresentation,
  deriveLeaderTaskStatus,
  latestLeaderInstruction,
  sortLeaderTasks,
} from "./presentation";

function task(overrides: Partial<LeaderTask> & Pick<LeaderTask, "id">): LeaderTask {
  return {
    agentId: `agent-${overrides.id}`,
    instructions: ["initial instruction"],
    status: "running",
    createdAt: "2026-12-20T08:00:00.000Z",
    updatedAt: "2026-12-20T08:00:00.000Z",
    ...overrides,
  };
}

describe("leader presentation", () => {
  beforeAll(async () => {
    if (!i18n.isInitialized) {
      await i18n.init();
    }
    await i18n.changeLanguage("en");
  });

  it("shows running, waiting, and failed counts without collapsing states", () => {
    const tasks = [
      task({ id: "a", status: "running" }),
      task({ id: "b", status: "waiting_input" }),
      task({ id: "c", status: "failed" }),
      task({ id: "d", status: "completed" }),
    ];
    expect(buildLeaderTasksPillPresentation(i18n.t, tasks)).toEqual({
      segments: [
        { bucket: "running", text: "1 running" },
        { bucket: "needs_input", text: "1 need input" },
        { bucket: "failed", text: "1 failed" },
      ],
      accessibilityLabel: "1 running, 1 need input, 1 failed",
    });
  });

  it("falls back to total count when only completed tasks remain", () => {
    expect(
      buildLeaderTasksPillPresentation(i18n.t, [
        task({ id: "a", status: "completed" }),
        task({ id: "b", status: "completed" }),
      ]),
    ).toEqual({
      segments: [{ bucket: null, text: "2 tasks" }],
      accessibilityLabel: "2 tasks",
    });
  });

  it("sorts actionable tasks first and newest first within each status", () => {
    const sorted = sortLeaderTasks([
      task({ id: "done", status: "completed", updatedAt: "2026-12-20T08:04:00.000Z" }),
      task({ id: "failed", status: "failed", updatedAt: "2026-12-20T08:03:00.000Z" }),
      task({ id: "run-old", status: "running", updatedAt: "2026-12-20T08:01:00.000Z" }),
      task({ id: "run-new", status: "running", updatedAt: "2026-12-20T08:02:00.000Z" }),
      task({ id: "wait", status: "waiting_input", updatedAt: "2026-12-20T08:00:00.000Z" }),
    ]);
    expect(sorted.map((entry) => entry.id)).toEqual([
      "wait",
      "run-new",
      "run-old",
      "failed",
      "done",
    ]);
  });

  it("derives waiting and failed states from live permissions and child status", () => {
    expect(deriveLeaderTaskStatus(task({ id: "a" }), 1, "running")).toBe("waiting_input");
    expect(deriveLeaderTaskStatus(task({ id: "a" }), 0, "error")).toBe("failed");
    expect(deriveLeaderTaskStatus(task({ id: "a", status: "completed" }), 1, "running")).toBe(
      "completed",
    );
  });

  it("uses the latest non-empty instruction as the row summary", () => {
    expect(
      latestLeaderInstruction(task({ id: "a", instructions: ["first", "  latest task  ", "   "] })),
    ).toBe("latest task");
    expect(latestLeaderInstruction(task({ id: "a", instructions: ["   "] }))).toBe("");
  });
});
