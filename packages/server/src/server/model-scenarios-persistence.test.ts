import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { DaemonConfigStore } from "./daemon-config-store.js";
import { loadPersistedConfig } from "./persisted-config.js";

test("model scenarios persist, replace as an array and survive a fresh store", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "model-scenarios-"));
  try {
    const initial = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    const store = new DaemonConfigStore(home, initial);
    const scenario = {
      id: "scenario",
      name: "推理",
      provider: "claude",
      model: "m1",
      thinkingOptionId: "medium",
      speed: "fast",
      planMode: true,
      models: [
        {
          provider: "claude",
          model: "m1",
          priority: 100,
          thinkingOptionId: "high",
          speed: "default",
          planMode: false,
        },
        { provider: "codex", model: "gpt", priority: 10, modelScenarioId: "fallback" },
      ],
    };
    const fallback = {
      id: "fallback",
      name: "备用场景",
      provider: "codex",
      model: "gpt",
      thinkingOptionId: "high",
    };
    await store.patch({ modelScenarios: [scenario, fallback] });
    expect(loadPersistedConfig(home).daemon?.modelScenarios).toEqual([scenario, fallback]);
    const changed = {
      ...scenario,
      model: "m2",
      models: [{ provider: "claude", model: "m2", priority: 200 }],
      speed: "default",
      planMode: false,
    };
    await store.patch({ modelScenarios: [changed] });
    const persisted = loadPersistedConfig(home);
    const reopened = new DaemonConfigStore(home, {
      ...initial,
      modelScenarios: persisted.daemon?.modelScenarios,
    });
    expect(reopened.get().modelScenarios).toEqual([changed]);
    await reopened.patch({ modelScenarios: [] });
    expect(loadPersistedConfig(home).daemon?.modelScenarios).toEqual([]);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
