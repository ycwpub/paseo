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
