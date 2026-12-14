import { afterEach, expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { arkLaunchCommand, ARK_AGENT_MARKER, ARK_CONNECTION_MARKER } from "./ark-launch-command.js";
import { CodexAppServerAgentClient } from "../agent/providers/codex-app-server-agent.js";
import {
  createFakeCodexAppServer,
  waitForNextEvent,
} from "../agent/providers/codex/test-utils/fake-app-server.js";
import { OpenCodeAgentClient } from "../agent/providers/opencode-agent.js";
import {
  TestOpenCodeClient,
  TestOpenCodeHarness,
} from "../agent/providers/opencode/test-utils/test-opencode-harness.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentSession } from "../agent/agent-sdk-types.js";
import { arkLocalModelId, arkNativeModelId } from "./ark-agent-model.js";

test.each([
  "second",
  "ep-SECOND",
  "paseo-ark/second",
  "paseo-ark/ep-SECOND",
  "oldSecond",
  "paseo-ark/oldSecond",
])("prepared native model mapping accepts only selected references: %s", (modelId) => {
  const env = {
    PASEO_ARK_AGENT_MODEL: JSON.stringify({
      modelId: "second",
      endpoint: "ep-SECOND",
      requestedModelId: "oldSecond",
    }),
  };
  expect(arkNativeModelId(modelId, env)).toBe("ep-SECOND");
  expect(arkLocalModelId(modelId, env)).toBe("oldSecond");
  expect(() => arkNativeModelId("paseo-ark/ep-OTHER", env)).toThrow(/reopen/);
  expect(arkLocalModelId("paseo-ark/ep-OTHER", env)).toBe("paseo-ark/ep-OTHER");
  expect(arkNativeModelId(modelId, {})).toBe(modelId);
  expect(arkLocalModelId(modelId, {})).toBe(modelId);
});

const sessions: AgentSession[] = [];
test("prepared qualified local IDs stay qualified without accepting a second provider prefix", () => {
  const env = {
    PASEO_ARK_AGENT_MODEL: JSON.stringify({
      modelId: "second",
      endpoint: "ep-SECOND",
      requestedModelId: "paseo-ark/second",
    }),
  };
  for (const modelId of ["second", "paseo-ark/second", "ep-SECOND", "paseo-ark/ep-SECOND"]) {
    expect(arkNativeModelId(modelId, env)).toBe("ep-SECOND");
    expect(arkLocalModelId(modelId, env)).toBe("paseo-ark/second");
  }
  expect(() => arkNativeModelId("paseo-ark/paseo-ark/second", env)).toThrow(/reopen/);
});

const gateways: ArkProjectGateway[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((session) => session.close()));
  gateways.splice(0).forEach((gateway) => gateway.close());
});

async function prepare(agent: "codex" | "opencode", modelId = "second") {
  const home = "/tmp/ark-native-request";
  const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
  config.arkConnections["ark-models"] = {
    id: "ark-models",
    api_key: "ARK_KEY",
    base_url: "https://model.example/v3",
    wire_api: "responses",
    agents: [agent],
    addTerminal: false,
    endpoint: "ep-first",
    models: { first: { endpoint: "ep-first" }, second: { endpoint: "ep-SECOND" } },
    defaultModelId: "first",
  };
  const providerId = `ark-models-${agent}`;
  config.providers[providerId] = {
    command: arkLaunchCommand(home, "ark-models", agent),
    env: { [ARK_CONNECTION_MARKER]: "ark-models", [ARK_AGENT_MARKER]: agent },
  };
  const gateway = new ArkProjectGateway({ enabled: () => true, authorize: vi.fn() as never });
  gateways.push(gateway);
  return (await gateway.prepareProvider({ home, config, providerId, modelId, networkEnv: {} }))!;
}

test("Codex native thread and turn RPCs use the selected endpoint without rewriting the local ID", async () => {
  const env = await prepare("codex");
  const fake = createFakeCodexAppServer();
  const client = new CodexAppServerAgentClient(createTestLogger(), undefined, {
    appServerProcess: {
      resolvePrefix: async () => ({ command: "codex", args: [] }),
      spawn: () => fake.child,
    },
  });
  const session = await client.createSession(
    { provider: "codex", cwd: "/tmp", model: "second", thinkingOptionId: "medium" },
    { env },
  );
  sessions.push(session);
  await session.startTurn("hello");
  expect(
    fake.requests().find((request) => request.method === "thread/start")?.params,
  ).toMatchObject({ model: "ep-SECOND" });
  expect(await fake.waitForTurnStart()).toMatchObject({ model: "ep-SECOND" });
  const completed = waitForNextEvent(session, "turn_completed");
  fake.completeTurn();
  await completed;
  expect((await session.getRuntimeInfo()).model).toBe("second");
  fake.assertNoErrors();
});

test("OpenCode HTTP selection uses the Ark provider and canonical key and retains the local ID on echo", async () => {
  const env = await prepare("opencode");
  const native = new TestOpenCodeClient();
  const harness = new TestOpenCodeHarness();
  harness.enqueueClient(native);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: harness,
    createClient: harness.createClient,
  });
  const session = await client.createSession(
    { provider: "opencode", cwd: "/tmp", model: "second" },
    { env },
  );
  sessions.push(session);
  await session.startTurn("hello");
  expect(native.calls.sessionPromptAsync[0]).toMatchObject({
    model: { providerID: "paseo-ark", modelID: "second" },
  });
  native.emitEvent({
    type: "message.updated",
    properties: {
      info: {
        id: "echo",
        sessionID: session.id,
        role: "user",
        model: { providerID: "paseo-ark", modelID: "second" },
      },
    },
  });
  expect((await session.getRuntimeInfo()).model).toBe("second");
  expect(session.describePersistence()?.metadata?.model).toBe("second");
  await expect(session.setModel!("third")).rejects.toThrow(/reopen/);
});

test("OpenCode Ark import reads behind the selected launch context and prepares a discovered native model", async () => {
  const env = await prepare("opencode", "first");
  const native = new TestOpenCodeClient();
  native.sessionMessagesResponse = {
    data: [
      {
        info: {
          id: "message",
          sessionID: "session-1",
          role: "user",
          model: { providerID: "paseo-ark", modelID: "second" },
          agent: "build",
          time: { created: 1 },
        },
        parts: [],
      },
    ],
  };
  const harness = new TestOpenCodeHarness();
  harness.enqueueClient(native);
  const client = new OpenCodeAgentClient(createTestLogger(), undefined, {
    serverManager: harness,
    createClient: harness.createClient,
  });
  const prepareModel = vi.fn(async () => undefined);
  const config = { provider: "opencode", cwd: "/tmp" };
  const imported = await client.importSession(
    { providerHandleId: "session-1", cwd: "/tmp" },
    { config, storedConfig: config, launchContext: { env, prepareModel } },
  );
  sessions.push(imported.session);
  expect(harness.acquisitions[0]).toMatchObject({ kind: "dedicated", env });
  expect(prepareModel).toHaveBeenCalledWith("paseo-ark/second");
});
