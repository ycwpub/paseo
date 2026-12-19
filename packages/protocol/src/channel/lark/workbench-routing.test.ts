import { describe, expect, it } from "vitest";
import type { LarkWorkbenchConfig } from "./workbench-types.js";
import { effectiveWorkbenchRouting } from "./workbench-routing.js";

const config: LarkWorkbenchConfig = {
  accountId: "account",
  enabled: true,
  defaultProjectId: "ai-project",
  defaultModel: "ai-model",
  summaryProjectId: "summary-project",
  summaryModel: "summary-model",
};

describe("workbench routing resolution", () => {
  it("keeps separate account defaults for matter summaries and other AI tasks", () => {
    expect(effectiveWorkbenchRouting({ config, task: "summary" })).toMatchObject({
      projectId: "summary-project",
      model: "summary-model",
      projectSource: "account",
    });
    expect(effectiveWorkbenchRouting({ config, task: "ai" })).toMatchObject({
      projectId: "ai-project",
      model: "ai-model",
      projectSource: "account",
    });
  });

  it("falls back summary routing to the legacy AI defaults when unset", () => {
    expect(
      effectiveWorkbenchRouting({
        config: {
          accountId: "account",
          enabled: true,
          defaultProjectId: "project",
          defaultProvider: "claude",
          defaultModel: "model",
          defaultModelScenarioId: "scenario",
        },
        task: "summary",
      }),
    ).toMatchObject({
      projectId: "project",
      provider: "claude",
      model: "model",
      modelScenarioId: "scenario",
    });
  });

  it("resolves overrides by matter > conversation > account for each task type", () => {
    expect(
      effectiveWorkbenchRouting({
        config,
        conversation: {
          projectId: "conversation-ai-project",
          model: "conversation-ai-model",
          summaryProjectId: "conversation-summary-project",
          summaryModel: "conversation-summary-model",
        },
        matter: {
          projectId: "matter-ai-project",
          model: "matter-ai-model",
          summaryProjectId: "matter-summary-project",
          summaryModel: "matter-summary-model",
        },
        task: "summary",
      }),
    ).toMatchObject({
      projectId: "matter-summary-project",
      model: "matter-summary-model",
      projectSource: "matter",
    });
    expect(
      effectiveWorkbenchRouting({
        config,
        conversation: { projectId: "conversation-ai-project", model: "conversation-ai-model" },
        matter: { projectId: "matter-ai-project", model: "matter-ai-model" },
        task: "ai",
      }),
    ).toMatchObject({
      projectId: "matter-ai-project",
      model: "matter-ai-model",
      projectSource: "matter",
    });
  });

  it("keeps legacy conversation routing applying to summaries and inherits unset fields field-by-field", () => {
    expect(
      effectiveWorkbenchRouting({
        config,
        conversation: {
          projectId: "conversation-project",
          model: "conversation-model",
          summaryModel: "summary-model-override",
        },
        task: "summary",
      }),
    ).toMatchObject({
      projectId: "conversation-project",
      model: "summary-model-override",
      projectSource: "conversation",
    });
  });

  it("does not inherit a lower-priority scenario after a higher scope selects a model", () => {
    expect(
      effectiveWorkbenchRouting({
        config: {
          accountId: "account",
          enabled: true,
          defaultProjectId: "project",
          defaultModelScenarioId: "account-scenario",
          summaryModelScenarioId: "summary-scenario",
        },
        matter: { summaryModel: "explicit" },
        task: "summary",
      }),
    ).toMatchObject({ model: "explicit", modelScenarioId: undefined });
  });
});
