import { expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { arkLaunchCommand, ARK_AGENT_MARKER, ARK_CONNECTION_MARKER } from "./ark-launch-command.js";

test.each(["direct", "external"] as const)(
  "strict %s authorizes the actual target without creating a model listener",
  async (mode) => {
    const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    const id = "ark-test";
    config.arkConnections[id] = {
      id,
      endpoint: "test",
      api_key: "KEY",
      base_url: "https://provider.test/v1",
      wire_api: "responses",
      agents: ["codex"],
      addTerminal: false,
      proxy:
        mode === "external"
          ? { mode, base_url: "https://gateway.test/v1", api_key: "GATEWAY_KEY" }
          : { mode },
    };
    config.providers[id + "-codex"] = {
      command: arkLaunchCommand("/tmp/test", id, "codex"),
      env: { [ARK_CONNECTION_MARKER]: id, [ARK_AGENT_MARKER]: "codex" },
    };
    const authorize = vi.fn(async () => ({ allowed: true })) as never;
    const gateway = new ArkProjectGateway({ enabled: () => true, authorize });
    const env = await gateway.prepareProvider({
      home: "/tmp/test",
      config,
      providerId: id + "-codex",
      workspaceId: "workspace",
      networkEnv: { PASEO_PROJECT_NETWORK_ISOLATION: "1" },
    });
    expect(env).toHaveProperty("PASEO_ARK_MODEL_ID", "test");
    expect(env).not.toHaveProperty("PASEO_ARK_PROJECT_TOKEN");
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        request: {
          kind: "http",
          method: "POST",
          url:
            mode === "external"
              ? "https://gateway.test/v1/responses"
              : "https://provider.test/v1/responses",
        },
      }),
    );
  },
);

test("strict direct mode authorizes the Ark protocol path resolved from /api", async () => {
  for (const [agent, wire, expected] of [
    ["codex", "responses", "https://ark-cn-beijing.bytedance.net/api/v3/responses"],
    ["claude", "messages", "https://ark-cn-beijing.bytedance.net/api/compatible/v1/messages"],
  ] as const) {
    const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
    const id = "ark-prefix";
    config.arkConnections[id] = {
      id,
      endpoint: "test",
      api_key: "KEY",
      base_url: "https://ark-cn-beijing.bytedance.net/api",
      wire_api: wire,
      agents: [agent],
      addTerminal: false,
    };
    config.providers[id + "-" + agent] = {
      command: arkLaunchCommand("/tmp/test", id, agent),
      env: { [ARK_CONNECTION_MARKER]: id, [ARK_AGENT_MARKER]: agent },
    };
    const authorize = vi.fn(async () => ({ allowed: true })) as never;
    const gateway = new ArkProjectGateway({ enabled: () => true, authorize });
    await gateway.prepareProvider({
      home: "/tmp/test",
      config,
      providerId: id + "-" + agent,
      workspaceId: "workspace",
      networkEnv: { PASEO_PROJECT_NETWORK_ISOLATION: "1" },
    });
    expect(authorize).toHaveBeenCalledWith(
      expect.objectContaining({
        request: { kind: "http", method: "POST", url: expected },
      }),
    );
  }
});

test("denied model targets cannot be launched", async () => {
  const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
  const id = "ark-denied";
  config.arkConnections[id] = {
    id,
    endpoint: "test",
    api_key: "KEY",
    base_url: "https://provider.test/v1",
    wire_api: "responses",
    agents: ["codex"],
    addTerminal: false,
  };
  config.providers[id + "-codex"] = {
    command: arkLaunchCommand("/tmp/test", id, "codex"),
    env: { [ARK_CONNECTION_MARKER]: id, [ARK_AGENT_MARKER]: "codex" },
  };
  const gateway = new ArkProjectGateway({
    enabled: () => true,
    authorize: async () => ({ allowed: false }) as never,
  });
  await expect(
    gateway.prepareProvider({
      home: "/tmp/test",
      config,
      providerId: id + "-codex",
      workspaceId: "workspace",
      networkEnv: { PASEO_PROJECT_NETWORK_ISOLATION: "1" },
    }),
  ).rejects.toThrow("项目未授权");
});
