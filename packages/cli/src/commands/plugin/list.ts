import type { Command } from "commander";
import type { PluginSummary } from "@getpaseo/protocol/messages";
import type { CommandOptions, ListResult } from "../../output/index.js";
import { listUnifiedPlugins, unifiedPluginSchema } from "./unified-catalog.js";

export async function runPluginListCommand(
  pluginId: string | undefined,
  options: CommandOptions,
  _command: Command,
  listPlugins: typeof listUnifiedPlugins = listUnifiedPlugins,
): Promise<ListResult<PluginSummary>> {
  const plugins = await listPlugins(options.daemonTarget);
  const data =
    pluginId === undefined
      ? plugins
      : plugins.filter((plugin) => plugin.id === pluginId || plugin.pluginId === pluginId);
  if (pluginId !== undefined && data.length === 0)
    throw new Error(`Plugin is not configured: ${pluginId}`);
  return { type: "list", data, schema: unifiedPluginSchema };
}
