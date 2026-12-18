import { expect, test } from "vitest";
import { applyNewAgentConfig } from "./service.js";

test("updates and clears schedule scenario parameters without losing other agent settings", () => {
  const target = {
    type: "new-agent" as const,
    config: { provider: "codex", cwd: "/tmp", model: "m", archiveOnFinish: false },
  };
  const patched = applyNewAgentConfig(target, {
    modelScenarioId: "daily",
    speed: "fast",
    planMode: false,
  });
  expect(patched.config).toMatchObject({
    modelScenarioId: "daily",
    speed: "fast",
    planMode: false,
    archiveOnFinish: false,
  });
  expect(
    applyNewAgentConfig(patched, { modelScenarioId: null, speed: null, planMode: null }).config,
  ).toEqual(target.config);
});

test("sets and clears schedule model arrays without losing other agent settings", () => {
  const target = {
    type: "new-agent" as const,
    config: { provider: "codex", cwd: "/tmp", model: "m", archiveOnFinish: false },
  };
  const models = [
    { provider: "claude", model: "haiku", priority: 200 },
    { modelScenarioId: "daily", provider: "codex", model: "gpt", priority: 100 },
  ];
  const patched = applyNewAgentConfig(target, { models });
  expect(patched.config).toMatchObject({
    models,
    archiveOnFinish: false,
  });
  expect(applyNewAgentConfig(patched, { models: null }).config.models).toBeUndefined();
  expect(applyNewAgentConfig(patched, { models: [] }).config.models).toBeUndefined();
});
