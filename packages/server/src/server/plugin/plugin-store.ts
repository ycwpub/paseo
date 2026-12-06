import { AsyncQueue, pathExists } from "./async-io.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { PluginManifestSchema, type PluginManifest } from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";

const PLUGIN_STORE_VERSION = 1;

const MarketplaceRecordSchema = z.object({
  id: z.string(),
  path: z.string(),
  addedAt: z.number(),
});

const InstalledPluginRecordSchema = z.object({
  id: z.string(),
  marketplaceId: z.string().optional(),
  sourcePath: z.string(),
  cachePath: z.string(),
  manifest: PluginManifestSchema,
  enabled: z.boolean(),
  skillIds: z.array(z.string()),
  mcpServerIds: z.array(z.string()),
  skillEnabled: z.record(z.string(), z.boolean()),
  mcpEnabled: z.record(z.string(), z.boolean()),
  installedAt: z.number(),
  updatedAt: z.number(),
});

const PluginStorePayloadSchema = z.object({
  version: z.literal(PLUGIN_STORE_VERSION),
  marketplaces: z.array(MarketplaceRecordSchema),
  installed: z.array(InstalledPluginRecordSchema),
});

export type MarketplaceRecord = z.infer<typeof MarketplaceRecordSchema>;
export type InstalledPluginRecord = z.infer<typeof InstalledPluginRecordSchema>;
type PluginStorePayload = z.infer<typeof PluginStorePayloadSchema>;

function createDefaultPayload(): PluginStorePayload {
  return { version: PLUGIN_STORE_VERSION, marketplaces: [], installed: [] };
}

function clonePayload(payload: PluginStorePayload): PluginStorePayload {
  return PluginStorePayloadSchema.parse(JSON.parse(JSON.stringify(payload)));
}

export class PluginStore {
  private readonly operations = new AsyncQueue();

  private readonly filePath: string;
  private loaded = false;
  private payload: PluginStorePayload = createDefaultPayload();

  constructor(paseoHome: string) {
    this.filePath = path.join(paseoHome, "plugins", "catalog.json");
  }

  async listMarketplaces(): Promise<MarketplaceRecord[]> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return clonePayload(this.payload).marketplaces;
    });
  }

  async upsertMarketplace(record: MarketplaceRecord): Promise<MarketplaceRecord> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = MarketplaceRecordSchema.parse(record);
      const marketplaces = this.payload.marketplaces.filter((entry) => entry.id !== parsed.id);
      marketplaces.push(parsed);
      await this.persist({ ...this.payload, marketplaces });
      return parsed;
    });
  }

  async removeMarketplace(id: string): Promise<boolean> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const marketplaces = this.payload.marketplaces.filter((entry) => entry.id !== id);
      if (marketplaces.length === this.payload.marketplaces.length) return false;
      await this.persist({ ...this.payload, marketplaces });
      return true;
    });
  }

  async listInstalled(): Promise<InstalledPluginRecord[]> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return clonePayload(this.payload).installed;
    });
  }

  async getInstalled(id: string): Promise<InstalledPluginRecord | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return this.payload.installed.find((entry) => entry.id === id) ?? null;
    });
  }

  async upsertInstalled(record: InstalledPluginRecord): Promise<InstalledPluginRecord> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = InstalledPluginRecordSchema.parse(record);
      const installed = this.payload.installed.filter((entry) => entry.id !== parsed.id);
      installed.push(parsed);
      await this.persist({ ...this.payload, installed });
      return parsed;
    });
  }

  async removeInstalled(id: string): Promise<boolean> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const installed = this.payload.installed.filter((entry) => entry.id !== id);
      if (installed.length === this.payload.installed.length) return false;
      await this.persist({ ...this.payload, installed });
      return true;
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    if (!(await pathExists(this.filePath))) {
      this.loaded = true;
      return;
    }
    await ensurePrivateFileAsync(this.filePath);
    this.payload = PluginStorePayloadSchema.parse(
      JSON.parse(await readFile(this.filePath, "utf8")) as unknown,
    );
    this.loaded = true;
  }

  private async persist(payload: PluginStorePayload): Promise<void> {
    const parsed = PluginStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}

export function pluginAuthorName(manifest: PluginManifest): string | undefined {
  if (typeof manifest.author === "string") return manifest.author;
  return manifest.author?.name;
}
