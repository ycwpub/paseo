import { AsyncQueue, ensurePrivateDirectoryAsync } from "./async-io.js";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import path from "node:path";
import {
  PluginHttpProjectConfigSchema,
  type PluginHttpProjectConfig,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";

function configKey(pluginId: string, projectId: string): string {
  return `${pluginId}\u0000${projectId}`;
}

function configFileName(pluginId: string, projectId: string): string {
  return `${createHash("sha256").update(configKey(pluginId, projectId)).digest("hex")}.json`;
}

export class PluginHttpConfigStore {
  private loaded = false;

  private readonly operations = new AsyncQueue();

  private readonly configs = new Map<string, PluginHttpProjectConfig>();

  constructor(private readonly directory: string) {}

  initialize(): Promise<void> {
    return this.operations.run(async () => await this.ensureLoaded());
  }
  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;

    await ensurePrivateDirectoryAsync(this.directory);
    for (const entry of await readdir(this.directory, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
      const filePath = path.join(this.directory, entry.name);
      try {
        await ensurePrivateFileAsync(filePath);
        const config = PluginHttpProjectConfigSchema.parse(
          JSON.parse(await readFile(filePath, "utf8")) as unknown,
        );
        this.configs.set(configKey(config.pluginId, config.projectId), config);
      } catch {
        // Invalid configuration files are ignored and can be replaced from the UI.
      }
    }

    this.loaded = true;
  }

  get(pluginId: string, projectId: string): Promise<PluginHttpProjectConfig | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();

      return this.configs.get(configKey(pluginId, projectId)) ?? null;
    });
  }

  list(): Promise<PluginHttpProjectConfig[]> {
    return this.operations.run(async () => {
      await this.ensureLoaded();

      return [...this.configs.values()];
    });
  }

  async save(config: PluginHttpProjectConfig): Promise<PluginHttpProjectConfig> {
    return this.operations.run(async () => {
      await this.ensureLoaded();

      const parsed = PluginHttpProjectConfigSchema.parse(config);
      await ensurePrivateDirectoryAsync(this.directory);
      const filePath = path.join(this.directory, configFileName(parsed.pluginId, parsed.projectId));
      await writePrivateFileAtomic(filePath, JSON.stringify(parsed, null, 2));
      this.configs.set(configKey(parsed.pluginId, parsed.projectId), parsed);
      return parsed;
    });
  }
}
