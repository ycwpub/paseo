import { readFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { expect, test, vi } from "vitest";
import { createPaseoApi } from "@getpaseo/client";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { resolveDaemonVersion } from "../../daemon-version.js";
import { BuiltinPluginLoader } from "./index.js";
import {
  companionCommandRpc,
  companionStateSchema,
} from "../../../../../../plugins/agent-dock-workbench/shared/companion.js";
import { boardsList } from "../../../../../../plugins/agent-dock-workbench/shared/boards.js";

test("native daemon vetoes UI/RPC archive before cancel and reload timers run with no client", async () => {
  const pluginId = "agent-dock-workbench";
  let finish!: () => void;
  let entered!: () => void;
  const active = new Promise<void>((resolve) => {
    entered = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const daemon = await createTestPaseoDaemon({
    agentClients: {
      claude: createTestAgentClient("claude", {
        beforeTurnComplete: async () => {
          entered();
          await gate;
        },
      }),
    },
    builtinPlugins: new BuiltinPluginLoader(undefined, [pluginId]),
    pluginsEnabled: true,
    logger: pino({ level: "error" }),
    mcpEnabled: false,
    relayEnabled: false,
  });
  const clientOptions = {
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: resolveDaemonVersion(import.meta.url),
  };
  let client = new DaemonClient(clientOptions);
  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    const paseo = createPaseoApi(client);
    // Boards works before the first companion RPC, on the startup SDK instance.
    expect(
      boardsList.output.parse(await client.invokePluginRpc(pluginId, boardsList.name, {})).length,
    ).toBeGreaterThan(0);
    const main = await paseo.agents.create({
      config: { provider: "claude/sonnet" },
      cwd: daemon.paseoHome,
      title: "Archive veto evidence",
    });
    await client.invokePluginRpc(pluginId, companionCommandRpc.name, {
      type: "main.adopt",
      agentId: main.id,
      name: "Companion",
    });
    const cancel = vi.spyOn(daemon.daemon.agentManager, "cancelAgentRun");
    await main.send("Local fake provider only");
    await active;
    const before = await daemon.daemon.agentStorage.get(main.id);
    await expect(main.archive()).rejects.toThrow(/companion|protected/i);
    expect(cancel).not.toHaveBeenCalled();
    expect(await daemon.daemon.agentStorage.get(main.id)).toEqual(before);
    finish();
    await main.waitForFinish(15_000);
    // No native bot is configured: exercise authenticated draft IPC without any external send.
    const drafted = companionStateSchema.parse(
      await client.invokePluginRpc(pluginId, companionCommandRpc.name, {
        type: "draft.create",
        channel: "lark_reply",
        target: "Operations",
        body: "Local IPC evidence",
        payload: { replyTo: "om_source", inThread: true, at: ["Reviewer"] },
      }),
    );
    await expect(
      client.invokePluginRpc(pluginId, companionCommandRpc.name, {
        type: "draft.send",
        draftId: drafted.drafts[0]!.id,
        confirmed: true,
        retryUncertain: false,
      }),
    ).rejects.toThrow(/Native operation failed or is unavailable/);
    await client.invokePluginRpc(pluginId, companionCommandRpc.name, {
      type: "watch.create",
      name: "No client",
      command: "printf native-daemon-watch",
      cwd: daemon.paseoHome,
      mode: "once",
      intervalSeconds: 1,
      timeoutSeconds: 1,
      cooldownSeconds: 0,
      confirmed: true,
    });
    expect(await client.reloadPlugin(pluginId)).toMatchObject({ status: "running" });
    await client.close();
    const file = path.join(daemon.paseoHome, "plugin-settings", pluginId, "data", "companion.json");
    await expect
      .poll(
        async () => companionStateSchema.parse(JSON.parse(await readFile(file, "utf8"))).watches[0],
        { timeout: 20_000, interval: 100 },
      )
      .toMatchObject({ state: "fired", fireCount: 1, lastOutput: "native-daemon-watch" });
    client = new DaemonClient(clientOptions);
    await client.connect();
    await client.invokePluginRpc(pluginId, companionCommandRpc.name, {
      type: "main.release",
      confirmed: true,
    });
    expect(await createPaseoApi(client).agents.ref(main.id).archive()).toMatchObject({
      archivedAt: expect.any(String),
    });
    cancel.mockRestore();
  } finally {
    finish();
    await client.close();
    await daemon.close();
  }
}, 60_000);
