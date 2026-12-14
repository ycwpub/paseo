import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { AgentManager } from "../agent-manager.js";
import { AgentStorage } from "../agent-storage.js";
import { OpenCodeAgentClient } from "./opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "./opencode/test-utils/test-opencode-harness.js";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { resolveArkModel } from "../../ark/ark-model-resolver.js";
import type { ArkConnection } from "@getpaseo/protocol/ark-models";

test.each([
  { explicit: undefined, historyModel: "second" },
  { explicit: undefined, historyModel: "ep-SECOND" },
  { explicit: undefined, historyModel: "oldSecond" },
  { explicit: "paseo-ark/ep-SECOND", historyModel: "first" },
  { explicit: "oldSecond", historyModel: "first" },
  { explicit: "third", historyModel: "second" },
  { explicit: "missing", historyModel: "second" },
  { explicit: undefined, historyModel: "missing" },
  { explicit: "third", historyModel: "missing" },
])(
  "production manager OpenCode import respects explicit $explicit over history $historyModel",
  async ({ explicit, historyModel }) => {
    const home = await mkdtemp(path.join(os.tmpdir(), "opencode-import-model-"));
    const logger = createTestLogger();
    const registry = new AgentStorage(path.join(home, "agents"), logger);
    const runtime = new TestOpenCodeHarness();
    const session = {
      id: "native",
      directory: home,
      title: "Native history",
      time: { created: 2000, updated: 3000 },
    };
    const messages = [
      {
        info: {
          id: "user",
          sessionID: "native",
          role: "user",
          time: { created: 2100 },
          model: { providerID: "paseo-ark", modelID: historyModel },
        },
        parts: [
          {
            id: "part",
            sessionID: "native",
            messageID: "user",
            type: "text",
            text: "history",
            time: { start: 2100 },
          },
        ],
      },
    ];
    const nativeClients = [new TestOpenCodeClient(), new TestOpenCodeClient()];
    for (const client of nativeClients) {
      client.sessionGetResponse = { data: session };
      client.sessionMessagesResponse = { data: messages };
      runtime.enqueueClient(client);
    }
    const connection: ArkConnection = {
      id: "ark-import",
      endpoint: "ep-FIRST",
      base_url: "https://example.com/v3",
      wire_api: "responses",
      api_key: "ARK_KEY",
      agents: ["opencode"],
      addTerminal: false,
      models: {
        first: { endpoint: "ep-FIRST" },
        second: { endpoint: "ep-SECOND" },
        third: { endpoint: "ep-THIRD" },
      },
      defaultModelId: "first",
      legacyAliases: {
        connectionIds: [],
        providerIds: [],
        modelRefs: ["oldSecond", "paseo-ark/oldSecond"].map((modelId) => ({
          connectionId: "ark-import",
          providerId: "ark-import-opencode",
          agent: "opencode" as const,
          modelId,
          targetModelId: "second",
        })),
      },
    };
    const prepared: (string | undefined)[] = [];
    const client = new OpenCodeAgentClient(logger, undefined, {
      serverManager: runtime,
      createClient: runtime.createClient,
    });
    vi.spyOn(client, "isAvailable").mockResolvedValue(true);
    const resumed = vi.spyOn(client, "resumeSession");
    const manager = new AgentManager({
      clients: { opencode: client },
      registry,
      logger,
      projectToolAuditLaunchContextFactory: async ({ modelId }) => {
        const env: Record<string, string> = {};
        const prepareSelection = async (requestedModelId?: string) => {
          prepared.push(requestedModelId);
          const selected = resolveArkModel({
            connections: { [connection.id]: connection },
            connectionId: connection.id,
            agent: "opencode",
            modelId: requestedModelId,
          });
          env.PASEO_ARK_AGENT_MODEL = JSON.stringify({
            modelId: selected.modelId,
            endpoint: selected.connection.endpoint,
            ...(requestedModelId ? { requestedModelId } : {}),
          });
        };
        // Bootstrap removes the OpenCode provider prefix during import preparation.
        const prepareModel = async (requestedModelId?: string) => {
          const importedModelId = requestedModelId?.startsWith("paseo-ark/")
            ? requestedModelId.slice("paseo-ark/".length)
            : requestedModelId;
          await prepareSelection(importedModelId);
        };
        await prepareSelection(modelId);
        return { env, prepareModel };
      },
    });
    try {
      const importing = manager.importProviderSession({
        provider: "opencode",
        providerHandleId: "native",
        cwd: home,
        workspaceId: "workspace",
        ...(explicit ? { model: explicit } : {}),
      });
      if (explicit === "missing" || (explicit === undefined && historyModel === "missing")) {
        await expect(importing).rejects.toThrow("Unknown");
        expect(resumed).not.toHaveBeenCalled();
        if (explicit === "missing") expect(runtime.clientCreations).toEqual([]);
        else expect(runtime.acquisitions).toMatchObject([{ releaseCount: 1 }]);
        return;
      }
      const imported = await importing;
      const resumedSession = await resumed.mock.results[0]!.value;
      await resumedSession.startTurn("continue imported history");
      const expected = (explicit ?? historyModel).replace(/^paseo-ark\//, "");
      expect(imported.config.model).toBe(expected);
      expect((await registry.get(imported.id))!.config!.model).toBe(expected);
      expect(resumed.mock.calls[0]![1]!.model).toBe(expected);
      expect(prepared).toEqual([explicit, expected]);
      const selection = JSON.parse(runtime.acquisitions.at(-1)!.env!.PASEO_ARK_AGENT_MODEL);
      const canonicalModelId = explicit === "third" ? "third" : "second";
      expect(selection).toMatchObject({
        modelId: canonicalModelId,
        endpoint: explicit === "third" ? "ep-THIRD" : "ep-SECOND",
      });
      expect(nativeClients[1]!.calls.sessionPromptAsync).toMatchObject([
        { model: { providerID: "paseo-ark", modelID: canonicalModelId } },
      ]);
      expect((await resumedSession.getRuntimeInfo()).model).toBe(expected);
      expect(resumedSession.describePersistence()?.metadata?.model).toBe(expected);
      await expect(resumedSession.setModel!("paseo-ark/missing")).rejects.toThrow(/reopen/);
      expect((await registry.get(imported.id))!.config!.model).toBe(expected);
    } finally {
      for (const agent of manager.listAgents()) await manager.closeAgent(agent.id);
      await rm(home, { recursive: true, force: true });
    }
  },
);
