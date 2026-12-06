import { expect, test } from "vitest";
import { Command } from "commander";
import type { PluginSummary } from "@getpaseo/protocol/messages";
import type { DaemonTarget } from "../../utils/daemon-target.js";
import { render } from "../../output/render.js";
import { createPluginCommand, runPluginListCommand } from "./index.js";
import { unifiedPluginSchema } from "./unified-catalog.js";

function pluginFixture(id: string, pluginId: string): PluginSummary {
  return {
    id,
    pluginId,
    name: pluginId,
    displayName: pluginId,
    version: "1.0.0",
    description: "",
    keywords: [],
    sourceType: "local",
    installed: true,
    enabled: true,
    installable: false,
    updateAvailable: false,
    skills: [],
    mcpServers: [],
    httpServices: [],
    apps: [],
    unsupportedComponents: [],
    warnings: [],
  };
}

const plugins = [
  pluginFixture("runtime:review", "review"),
  pluginFixture("runtime:review-extra", "review-extra"),
];
const daemonTarget: DaemonTarget = { kind: "endpoint", host: "wss://plugins.test:443" };

test.each([{ id: "review" }, { id: undefined }])(
  "plugin ls command action forwards optional identifier %j and selected target",
  async ({ id }) => {
    const calls: unknown[] = [];
    const args = ["ls"];
    if (id !== undefined) args.push(id);
    args.push("--host", daemonTarget.host, "--json");
    await createPluginCommand(async (pluginId, options) => {
      calls.push({ id: pluginId, target: options.daemonTarget, json: options.json });
      return { type: "list", data: [], schema: unifiedPluginSchema };
    })
      .exitOverride()
      .parseAsync(args, { from: "user" });
    expect(calls).toEqual([{ id, target: daemonTarget, json: true }]);
  },
);

async function listResult(pluginId: string | undefined) {
  const targets: DaemonTarget[] = [];
  const result = await runPluginListCommand(
    pluginId,
    { daemonTarget },
    new Command(),
    async (target) => {
      targets.push(target);
      return plugins;
    },
  );
  expect(targets).toEqual([daemonTarget]);
  return result;
}

test("plugin ls registers an optional exact identifier without replacing source status or update", () => {
  const plugin = createPluginCommand();
  const list = plugin.commands.find((command) => command.name() === "ls");
  expect(
    list?.registeredArguments.map((argument) => ({
      name: argument.name(),
      required: argument.required,
    })),
  ).toEqual([{ name: "id", required: false }]);
  expect(plugin.commands.find((command) => command.name() === "status")?.description()).toBe(
    "Check plugin source updates",
  );
  expect(plugin.commands.find((command) => command.name() === "update")?.description()).toBe(
    "Update a Git-managed plugin",
  );
});

test.each(["runtime:review", "review"])("plugin ls filters exactly by %s", async (id) => {
  const result = await listResult(id);
  expect(result.data).toEqual([plugins[0]]);
  expect(JSON.parse(render(result, { format: "json" }))).toEqual([plugins[0]]);
});

test("plugin ls without an identifier retains the whole unified catalog", async () => {
  expect((await listResult(undefined)).data).toBe(plugins);
});

test.each(["missing", "rev"])("plugin ls rejects missing or partial identifier %s", async (id) => {
  await expect(listResult(id)).rejects.toThrow(`Plugin is not configured: ${id}`);
});

test("plugin ls propagates catalog read failures", async () => {
  await expect(
    runPluginListCommand(undefined, { daemonTarget }, new Command(), async () => {
      throw new Error("catalog unavailable");
    }),
  ).rejects.toThrow("catalog unavailable");
});
