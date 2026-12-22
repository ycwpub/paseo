import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { ModelScenario } from "@getpaseo/protocol/model-scenarios";
import { AgentManager } from "../agent/agent-manager.js";
import { AgentStorage } from "../agent/agent-storage.js";
import { createAgentCommand } from "../agent/create-agent/create.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { LarkModelRouting } from "../model-scenarios/lark-routing.js";
import type { ProviderSnapshotManager } from "../agent/provider-snapshot-manager.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import { ScheduleService } from "./service.js";

const NO_UNATTENDED_SCHEDULE_POLICY: Pick<ProviderSnapshotManager, "resolveCreateConfig"> = {
  async resolveCreateConfig(input) {
    return {
      modeId: input.unattended ? input.requestedMode : "interactive",
      providerOptions: input.providerOptions,
    };
  },
};

describe("ScheduleService model scenarios", () => {
  let tempDir: string;
  let agentStorage: AgentStorage;
  let now: Date;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "schedule-model-scenario-test-"));
    await mkdir(join(tempDir, "agents"), { recursive: true });
    agentStorage = new AgentStorage(join(tempDir, "agents"), createTestLogger());
    await agentStorage.initialize();
    now = new Date("2026-01-01T00:00:00.000Z");
  });

  afterEach(async () => {
    await agentStorage.flush();
    await rm(tempDir, { recursive: true, force: true });
  });

  test("resolves the current model scenario on each scheduled run", async () => {
    const logger = createTestLogger();
    const manager = new AgentManager({
      logger,
      clients: createTestAgentClients(),
      registry: agentStorage,
    });
    // The routing reads the live array on every run, which is how a schedule
    // picks up scenario edits between ticks instead of a frozen snapshot.
    const scenarios: ModelScenario[] = [
      { id: "daily", name: "每日", provider: "claude", model: "haiku", thinkingOptionId: "high" },
    ];
    const routing = new LarkModelRouting(manager, () => scenarios, { probe: async () => {} });
    const service = new ScheduleService({
      paseoHome: tempDir,
      logger,
      agentManager: manager,
      agentStorage,
      modelRouting: routing,
      providerSnapshotManager: NO_UNATTENDED_SCHEDULE_POLICY as ProviderSnapshotManager,
      now: () => now,
      createAgent: (input) =>
        createAgentCommand(
          {
            agentManager: manager,
            agentStorage,
            logger,
            providerSnapshotManager: NO_UNATTENDED_SCHEDULE_POLICY as ProviderSnapshotManager,
          },
          input,
        ),
      createDirectoryWorkspace: async (input): Promise<PersistedWorkspaceRecord> => {
        const timestamp = new Date().toISOString();
        return {
          workspaceId: "wks_model_scenario_test",
          projectId: "test-project",
          cwd: input.cwd,
          kind: "directory",
          displayName: "test-project",
          title: input.firstAgentContext.prompt,
          branch: null,
          baseBranch: null,
          createdAt: timestamp,
          updatedAt: timestamp,
          archivedAt: null,
        };
      },
      createPaseoWorktreeWorkspace: async () => {
        throw new Error("worktree isolation is not used by this test");
      },
      archiveWorkspace: async () => {},
    });
    try {
      const created = await service.create({
        prompt: "Respond hello",
        cadence: { type: "every", everyMs: 60_000 },
        target: {
          type: "new-agent",
          config: {
            provider: "claude",
            model: "stale",
            modelScenarioId: "daily",
            cwd: tempDir,
            archiveOnFinish: false,
          },
        },
      });
      await service.runOnce(created.id);
      const first = (await service.inspect(created.id)).runs[0]!;
      expect(first.status).toBe("succeeded");
      expect(manager.getAgent(first.agentId!)?.config).toMatchObject({
        model: "haiku",
        thinkingOptionId: "high",
      });
      expect(manager.getAgent(first.agentId!)?.labels?.["lark.modelRouting"]).toContain(
        '"modelScenarioId":"daily"',
      );

      scenarios[0] = { ...scenarios[0]!, model: "sonnet", thinkingOptionId: "low" };
      await service.runOnce(created.id);
      const second = (await service.inspect(created.id)).runs.find((run) => run.id !== first.id)!;
      expect(second.status).toBe("succeeded");
      expect(manager.getAgent(second.agentId!)?.config).toMatchObject({
        model: "sonnet",
        thinkingOptionId: "low",
      });

      expect(await service.getModelScenarioReferences()).toMatchObject([
        { id: created.id, scenarioId: "daily", kind: "schedule" },
      ]);

      const viaModels = await service.create({
        prompt: "Respond via model array",
        cadence: { type: "every", everyMs: 60_000 },
        target: {
          type: "new-agent",
          config: {
            provider: "claude",
            model: "stale",
            models: [
              {
                modelScenarioId: "daily",
                provider: "claude",
                model: "stale",
                priority: 100,
              },
            ],
            cwd: tempDir,
            archiveOnFinish: false,
          },
        },
      });
      await service.runOnce(viaModels.id);
      const viaModelsRun = (await service.inspect(viaModels.id)).runs[0]!;
      expect(viaModelsRun.status).toBe("succeeded");
      expect(manager.getAgent(viaModelsRun.agentId!)?.config).toMatchObject({
        model: "sonnet",
        thinkingOptionId: "low",
      });
      const references = await service.getModelScenarioReferences();
      expect(references).toHaveLength(2);
      expect(references).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ id: created.id, scenarioId: "daily", kind: "schedule" }),
          expect.objectContaining({ id: viaModels.id, scenarioId: "daily", kind: "schedule" }),
        ]),
      );

      const direct = await service.create({
        prompt: "Respond via custom model array",
        cadence: { type: "every", everyMs: 60_000 },
        target: {
          type: "new-agent",
          config: {
            provider: "claude",
            model: "stale",
            models: [
              { provider: "claude", model: "sonnet", priority: 100 },
              { provider: "claude", model: "haiku", priority: 200 },
            ],
            cwd: tempDir,
            archiveOnFinish: false,
          },
        },
      });
      await service.runOnce(direct.id);
      const directRun = (await service.inspect(direct.id)).runs[0]!;
      expect(directRun.status).toBe("succeeded");
      expect(manager.getAgent(directRun.agentId!)?.config).toMatchObject({
        model: "sonnet",
      });
    } finally {
      await service.stop();
    }
  });
});
