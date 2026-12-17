import { expect, test } from "vitest";
import { ScheduleNewAgentTargetConfigSchema } from "./types.js";
import { ScheduleUpdateRequestSchema } from "./extended-rpc-schemas.js";
import { collectModelScenarioReferences, assertModelScenarioRemoval } from "../model-scenarios.js";

test("persists scenario and execution overrides in create and update wire messages", () => {
  const parameters = { modelScenarioId: "daily", speed: "fast", planMode: false };
  expect(
    ScheduleNewAgentTargetConfigSchema.parse({ provider: "codex", cwd: "/tmp", ...parameters }),
  ).toMatchObject(parameters);
  expect(
    ScheduleUpdateRequestSchema.parse({
      type: "schedule/update",
      requestId: "r",
      scheduleId: "s",
      newAgentConfig: { modelScenarioId: null, speed: null, planMode: null },
    }),
  ).toMatchObject({ newAgentConfig: { modelScenarioId: null, speed: null, planMode: null } });
});

test("paused schedules retain references and block scenario deletion", () => {
  const references = collectModelScenarioReferences({
    bots: [],
    commands: [],
    processors: [],
    modes: [],
    schedules: [
      {
        id: "s",
        name: "日报",
        status: "paused",
        target: { type: "new-agent", config: { modelScenarioId: "daily" } },
      },
      { id: "other", name: null, status: "active", target: { type: "agent", agentId: "a" } },
    ],
  });
  expect(references).toEqual([
    { id: "s", name: "日报", scenarioId: "daily", kind: "schedule", enabled: false },
  ]);
  expect(() =>
    assertModelScenarioRemoval(
      [{ id: "daily", name: "每日", provider: "codex", model: "m", thinkingOptionId: null }],
      [],
      references,
    ),
  ).toThrow("日报");
});
