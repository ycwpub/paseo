import { describe, expect, it } from "vitest";
import type {
  AgentPersistenceHandle,
  AgentSession,
  AgentSessionConfig,
  ImportProviderSessionContext,
} from "./agent-sdk-types.js";
import { importSessionFromPersistence } from "./ark-session-import.js";

function config(cwd: string): AgentSessionConfig {
  return { provider: "omp", cwd };
}

function context(cwd: string): ImportProviderSessionContext {
  return { config: config(cwd), storedConfig: config(cwd) };
}

function fakeSession(described: AgentPersistenceHandle | null): AgentSession {
  return {
    async *streamHistory() {},
    describePersistence: () => described,
  } as unknown as AgentSession;
}

describe("Ark session import policy", () => {
  it("keeps an explicit selected local model over discovered history in production context shape", async () => {
    const cwd = "/tmp/ark-import";
    const selected = { provider: "opencode", cwd, model: "third" };
    const prepareModel = async (modelId?: string) => {
      expect(modelId).toBe("third");
      launchContext.env.PASEO_ARK_AGENT_MODEL = JSON.stringify({
        modelId: "third",
        endpoint: "ep-THIRD",
        requestedModelId: "third",
      });
    };
    const launchContext = {
      env: {
        PASEO_ARK_AGENT_MODEL: JSON.stringify({
          modelId: "third",
          endpoint: "ep-THIRD",
          requestedModelId: "third",
        }),
      },
      prepareModel,
    };
    const imported = await importSessionFromPersistence({
      provider: "opencode",
      request: { providerHandleId: "native", cwd },
      context: { config: selected, storedConfig: selected, launchContext },
      config: { model: "paseo-ark/second" },
      resumeSession: async (_handle, resumedConfig) => {
        expect(resumedConfig!.model).toBe("third");
        return fakeSession(null);
      },
    });
    expect(imported.config.model).toBe("third");
    expect(imported.persistence.metadata!.model).toBe("third");
  });
  it("prepares the discovered model before resuming without rewriting stored model IDs", async () => {
    const cwd = "/tmp/ark-import";
    const calls: string[] = [];
    const launchContext = {
      env: { MODEL: "first" },
      prepareModel: async (modelId?: string) => {
        calls.push(`prepare:${modelId}`);
        launchContext.env.MODEL = modelId!;
      },
    };
    const imported = await importSessionFromPersistence({
      provider: "opencode",
      request: { providerHandleId: "native", cwd },
      context: { ...context(cwd), launchContext },
      config: { model: "legacy-second" },
      resumeSession: async (_handle, resumedConfig, launch) => {
        calls.push(`resume:${launch?.env?.MODEL}`);
        expect(resumedConfig?.model).toBe("legacy-second");
        return fakeSession(null);
      },
    });
    expect(calls).toEqual(["prepare:legacy-second", "resume:legacy-second"]);
    expect(imported.config.model).toBe("legacy-second");
  });
});
