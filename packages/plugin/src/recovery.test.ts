import { expect, test } from "vitest";
import {
  classifyRecoveryOwner,
  latestRecoveryActivity,
  recoveryCandidateOutcome,
  recoveryOutcomeGuardReason,
} from "./recovery.js";

test.each([
  { background: true },
  { internal: true },
  { owner: "hub" },
  { parentAgentId: "parent" },
  { injectedMessage: true },
  { metadata: { "agent-dock-workbench.recoveryOwner": "injected" } },
  { metadata: { managedBy: "lark" } },
  { metadata: { "agent-dock-workbench.origin": "maintenance" } },
  { metadata: { origin: "schedule" } },
  { metadata: { origin: "scheduled" } },
  { metadata: { scheduleId: "schedule" } },
])("classifies internal recovery ownership: %j", (input) => {
  expect(classifyRecoveryOwner(input)).toBe("internal");
});

test("classifies normal recovery ownership unless explicitly managed", () => {
  expect(classifyRecoveryOwner({})).toBe("normal");
  expect(
    classifyRecoveryOwner({
      metadata: {
        "agent-dock-workbench.recoveryOwner": "agent-dock-workbench",
        origin: "normal",
      },
    }),
  ).toBe("normal");
});

test("latest recovery activity only counts matching turns and valid timestamps", () => {
  expect(
    latestRecoveryActivity(
      [
        { turnId: "t", timestamp: "2026-12-22T10:00:00.000Z" },
        { turnId: "other", timestamp: "2026-12-22T12:00:00.000Z" },
        { turnId: "t", timestamp: "2026-12-22T11:00:00.000Z" },
        { turnId: "t", timestamp: "not-a-date" },
        { turnId: "t" },
      ],
      "t",
    ),
  ).toBe(Date.parse("2026-12-22T11:00:00.000Z"));
  expect(latestRecoveryActivity([], "t")).toBeUndefined();
  expect(
    latestRecoveryActivity([{ turnId: "other", timestamp: "2026-12-22T10:00:00.000Z" }], "t"),
  ).toBeUndefined();
});

test("maps last turn outcomes for recovery candidates and guards", () => {
  expect(recoveryCandidateOutcome(undefined)).toBe("open");
  expect(recoveryCandidateOutcome("running")).toBe("open");
  expect(recoveryCandidateOutcome("completed")).toBe("completed");
  expect(recoveryCandidateOutcome("failed")).toBe("failed");
  expect(recoveryCandidateOutcome("canceled")).toBe("canceled");
  expect(recoveryOutcomeGuardReason("running")).toBeNull();
  expect(recoveryOutcomeGuardReason(undefined)).toBeNull();
  expect(recoveryOutcomeGuardReason("canceled")).toBe("user_stopped");
  expect(recoveryOutcomeGuardReason("completed")).toBe("outcome_received");
  expect(recoveryOutcomeGuardReason("failed")).toBe("outcome_received");
});
