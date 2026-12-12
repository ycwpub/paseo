import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it } from "vitest";
import { PluginService } from "../../../plugins/index.js";
import { PluginRuntime } from "../../../plugins/runtime.js";
import { BuiltinPluginLoader } from "../../../plugins/builtin/index.js";
import { DaemonConfigStore } from "../../../daemon-config-store.js";
import { writePrivateFileAtomic } from "../../../private-files.js";
import { createLarkNativeHost } from "./native-host.js";

it("accepts Lark output through an installed native plugin and rejects disabled plugins", async () => {
  const home = await mkdtemp(path.join(tmpdir(), "lark-output-registry-"));
  const directory = path.join(home, "fixture");
  await mkdir(directory);
  await writePrivateFileAtomic(
    path.join(directory, "paseo-plugin.json"),
    JSON.stringify({ id: "output-fixture", requirements: { paseo: ">=0.8.0" } }),
  );
  await writePrivateFileAtomic(
    path.join(directory, "index.server.ts"),
    `
import { defineRpc } from '@getpaseo/plugin';
import { z } from 'zod';
const submit = defineRpc({ name: 'output.submit', input: z.object({ instanceId: z.string(), source: z.literal('lark'), response: z.object({ actionId: z.literal('yes') }), operatorOpenId: z.literal('ou_user') }), output: z.object({ accepted: z.boolean() }) });
export default function contribute(server) { server.handle(submit, async (input) => ({ accepted: input.instanceId === 'instance' })); return () => undefined; }
`,
  );
  const logger = pino({ level: "silent" });
  const config = new DaemonConfigStore(home, {
    mcp: { injectIntoAgents: true },
    browserTools: { enabled: false },
    providers: {},
    metadataGeneration: { providers: [] },
    autoArchiveAfterMerge: false,
    enableTerminalAgentHooks: false,
    appendSystemPrompt: "",
    pluginsEnabled: true,
    plugins: { "output-fixture": { source: "directory", path: directory, enabled: true } },
  });
  const runtime = new PluginRuntime(logger, "0.19.2", {
    sessionHost: {
      async attachPluginSocket(_pluginId, socket) {
        const closed = new Promise<void>((resolve) => socket.once("close", resolve));
        socket.on("message", (data) => {
          if (typeof data !== "string" || JSON.parse(data).type !== "hello") return;
          socket.send(
            JSON.stringify({
              type: "session",
              message: {
                type: "status",
                payload: {
                  status: "server_info",
                  serverId: "lark-registry-test",
                  hostname: "test",
                  version: "0.19.2",
                  features: {},
                },
              },
            }),
          );
        });
        return { closed };
      },
    },
  });
  const plugins = new PluginService(logger, config, "0.19.2", {
    runtime,
    builtinPlugins: new BuiltinPluginLoader(home, []),
  });
  try {
    await plugins.start();
    expect(await plugins.listPlugins()).toContainEqual(
      expect.objectContaining({ id: "output-fixture", status: "running" }),
    );
    const binding = {
      botId: "bot",
      appId: "app",
      chatId: "chat",
      agentId: "agent",
      operatorOpenId: "ou_user",
    };
    const host = createLarkNativeHost({
      manager: { getTimelineRows: async () => [] },
      binding: async () => binding,
      plugins: {
        invoke: (pluginId, method, input) => plugins.invokePluginRpc(pluginId, method, input),
      },
    });
    const spec = {
      pluginId: "output-fixture",
      instanceId: "instance",
      kind: "action" as const,
      title: "Choose",
      text: "Approve",
      actions: [{ id: "yes", label: "Yes" }],
      fields: [],
      operatorOpenId: "ou_user",
    };
    await host.agentDockOutputSubmit(binding, spec, { actionId: "yes" }, "ou_user");
    await expect(
      host.agentDockOutputSubmit(
        binding,
        { ...spec, instanceId: "wrong" },
        { actionId: "yes" },
        "ou_user",
      ),
    ).rejects.toThrow("accepted");
    await plugins.disablePlugin("output-fixture");
    await expect(
      host.agentDockOutputSubmit(binding, spec, { actionId: "yes" }, "ou_user"),
    ).rejects.toThrow();
  } finally {
    await plugins.stopAllPlugins();
    await rm(home, { recursive: true, force: true });
  }
}, 30000);
