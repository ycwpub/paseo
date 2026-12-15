import { expect, test, vi } from "vitest";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ArkProjectGateway } from "./ark-project-gateway.js";
import { arkLaunchCommand, ARK_AGENT_MARKER, ARK_CONNECTION_MARKER } from "./ark-launch-command.js";

test("strict mode rejects a shared local gateway before any HTTP call", async () => {
  const config = MutableDaemonConfigSchema.parse({ mcp: { injectIntoAgents: false } });
  const id = "ark-local";
  config.arkConnections[id] = {
    id,
    endpoint: "test",
    api_key: "KEY",
    base_url: "https://provider.test/v1",
    wire_api: "responses",
    agents: ["codex"],
    addTerminal: false,
    proxy: { mode: "local" },
  };
  config.providers[id + "-codex"] = {
    command: arkLaunchCommand("/tmp/test", id, "codex"),
    env: { [ARK_CONNECTION_MARKER]: id, [ARK_AGENT_MARKER]: "codex" },
  };
  const authorize = vi.fn();
  const gateway = new ArkProjectGateway({ enabled: () => true, authorize });
  await expect(
    gateway.prepareProvider({
      home: "/tmp/test",
      config,
      providerId: id + "-codex",
      workspaceId: "workspace",
      networkEnv: { PASEO_PROJECT_NETWORK_ISOLATION: "1" },
    }),
  ).rejects.toThrow("严格项目");
  expect(authorize).not.toHaveBeenCalled();
});
