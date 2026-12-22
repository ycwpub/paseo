import { readFile } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type pino from "pino";
import { z } from "zod";
import equal from "fast-deep-equal";
import {
  McpServerSchema,
  McpServerCreateInputSchema,
  McpServerUpdateInputSchema,
  type McpServer,
  type McpServerCreateInput,
  type McpServerUpdateInput,
} from "@getpaseo/protocol/messages";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../private-files.js";
import { AsyncQueue, pathExists } from "../plugin/async-io.js";

const MCP_STORE_VERSION = 1;

const McpStorePayloadSchema = z.object({
  version: z.literal(MCP_STORE_VERSION),
  servers: z.array(McpServerSchema),
});

type McpStorePayload = z.infer<typeof McpStorePayloadSchema>;

function createDefaultPayload(): McpStorePayload {
  return { version: MCP_STORE_VERSION, servers: [] };
}

function clonePayload(payload: McpStorePayload): McpStorePayload {
  return McpStorePayloadSchema.parse(JSON.parse(JSON.stringify(payload)));
}

function nowMs(): number {
  return Date.now();
}

function canonicalName(name: string): string {
  return name.trim().toLowerCase();
}

function isImportedOriginalJson(originalJson: string | undefined): boolean {
  if (!originalJson?.trim()) return false;
  try {
    const parsed = JSON.parse(originalJson) as { __paseoImported?: unknown };
    return parsed.__paseoImported === true;
  } catch {
    return false;
  }
}

export interface ImportedMcpServerInput extends McpServerCreateInput {
  pluginId?: string;
  pluginName?: string;
}

export class McpStore {
  private readonly operations = new AsyncQueue();
  private readonly filePath: string;
  private readonly logger: pino.Logger;
  private loaded = false;
  private payload: McpStorePayload = createDefaultPayload();

  constructor(options: { paseoHome: string; logger: pino.Logger }) {
    this.filePath = path.join(options.paseoHome, "mcp.json");
    this.logger = options.logger.child({ module: "mcp-store" });
  }

  list(): Promise<McpServer[]> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return clonePayload(this.payload).servers;
    });
  }

  get(id: string): Promise<McpServer | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      return this.payload.servers.find((server) => server.id === id) ?? null;
    });
  }

  create(input: McpServerCreateInput): Promise<McpServer> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = McpServerCreateInputSchema.parse(input);
      const timestamp = nowMs();
      const server = McpServerSchema.parse({
        id: randomUUID(),
        name: parsed.name,
        description: parsed.description,
        enabled: parsed.enabled ?? true,
        transport: parsed.transport,
        tools: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        originalJson: parsed.originalJson ?? "{}",
      });
      await this.replaceAndPersist({ ...this.payload, servers: [...this.payload.servers, server] });
      return server;
    });
  }

  upsertImported(input: ImportedMcpServerInput): Promise<McpServer> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = McpServerCreateInputSchema.parse(input);
      const timestamp = nowMs();
      const index = this.payload.servers.findIndex(
        (server) => canonicalName(server.name) === canonicalName(parsed.name),
      );
      if (index >= 0) {
        const current = this.payload.servers[index]!;
        if (
          (input.pluginId && current.pluginId !== input.pluginId) ||
          (!input.pluginId && current.pluginId)
        ) {
          this.logger.warn(
            { name: parsed.name, pluginId: input.pluginId, existingPluginId: current.pluginId },
            "Skipping imported MCP server because another plugin owns the name",
          );
          return McpServerSchema.parse(current);
        }
        if (!isImportedOriginalJson(current.originalJson)) {
          this.logger.warn(
            { name: parsed.name, existingServerId: current.id },
            "Skipping imported MCP server because a user server with the same name already exists",
          );
          return McpServerSchema.parse(current);
        }
        const next = McpServerSchema.parse({
          ...current,
          name: parsed.name,
          description: parsed.description ?? current.description,
          transport: parsed.transport,
          originalJson: parsed.originalJson ?? current.originalJson,
          pluginId: input.pluginId,
          pluginName: input.pluginName,
          // Preserve the user's existing enabled/disabled choice on repeated
          // startup imports. Imported MCP servers are enabled by default only
          // when first seen.
          enabled: current.enabled,
        });
        if (equal(current, next)) {
          return McpServerSchema.parse(current);
        }
        const server = McpServerSchema.parse({ ...next, updatedAt: timestamp });
        const servers = [...this.payload.servers];
        servers[index] = server;
        await this.replaceAndPersist({ ...this.payload, servers });
        return server;
      }

      const server = McpServerSchema.parse({
        id: randomUUID(),
        name: parsed.name,
        description: parsed.description,
        enabled: parsed.enabled ?? true,
        transport: parsed.transport,
        tools: [],
        createdAt: timestamp,
        updatedAt: timestamp,
        originalJson: parsed.originalJson ?? "{}",
        pluginId: input.pluginId,
        pluginName: input.pluginName,
      });
      await this.replaceAndPersist({ ...this.payload, servers: [...this.payload.servers, server] });
      return server;
    });
  }

  update(input: McpServerUpdateInput): Promise<McpServer | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const parsed = McpServerUpdateInputSchema.parse(input);
      const index = this.payload.servers.findIndex((server) => server.id === parsed.id);
      if (index < 0) return null;
      const current = this.payload.servers[index]!;
      const server = McpServerSchema.parse({
        ...current,
        ...(parsed.name !== undefined ? { name: parsed.name } : {}),
        ...(parsed.description !== undefined ? { description: parsed.description } : {}),
        ...(parsed.enabled !== undefined ? { enabled: parsed.enabled } : {}),
        ...(parsed.transport !== undefined ? { transport: parsed.transport } : {}),
        ...(parsed.originalJson !== undefined ? { originalJson: parsed.originalJson } : {}),
        updatedAt: nowMs(),
      });
      const servers = [...this.payload.servers];
      servers[index] = server;
      await this.replaceAndPersist({ ...this.payload, servers });
      return server;
    });
  }

  updateTestResult(
    id: string,
    result: Pick<McpServer, "lastTestStatus" | "tools"> & { lastConnected?: number },
  ): Promise<McpServer | null> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const index = this.payload.servers.findIndex((server) => server.id === id);
      if (index < 0) return null;
      const current = this.payload.servers[index]!;
      const server = McpServerSchema.parse({
        ...current,
        lastTestStatus: result.lastTestStatus,
        tools: result.tools ?? current.tools,
        ...(result.lastConnected !== undefined ? { lastConnected: result.lastConnected } : {}),
        updatedAt: nowMs(),
      });
      const servers = [...this.payload.servers];
      servers[index] = server;
      await this.replaceAndPersist({ ...this.payload, servers });
      return server;
    });
  }

  delete(id: string): Promise<boolean> {
    return this.operations.run(async () => {
      await this.ensureLoaded();
      const servers = this.payload.servers.filter((server) => server.id !== id);
      if (servers.length === this.payload.servers.length) return false;
      await this.replaceAndPersist({ ...this.payload, servers });
      return true;
    });
  }

  reload(): Promise<{ servers: McpServer[]; changed: boolean }> {
    return this.operations.run(async () => {
      const previous = this.payload;
      const next = await this.readPayloadFromDisk();
      this.payload = next;
      this.loaded = true;
      return { servers: clonePayload(next).servers, changed: !equal(previous, next) };
    });
  }

  private async ensureLoaded(): Promise<void> {
    if (this.loaded) return;
    this.payload = await this.readPayloadFromDisk();
    this.loaded = true;
  }

  private async readPayloadFromDisk(): Promise<McpStorePayload> {
    if (!(await pathExists(this.filePath))) {
      return createDefaultPayload();
    }
    await ensurePrivateFileAsync(this.filePath);
    const raw = await readFile(this.filePath, "utf8");
    try {
      return McpStorePayloadSchema.parse(JSON.parse(raw));
    } catch (error) {
      this.logger.error({ err: error, filePath: this.filePath }, "Failed to parse MCP store");
      throw error;
    }
  }

  private async replaceAndPersist(payload: McpStorePayload): Promise<void> {
    const parsed = McpStorePayloadSchema.parse(payload);
    await writePrivateFileAtomic(this.filePath, JSON.stringify(parsed, null, 2));
    this.payload = parsed;
    this.loaded = true;
  }
}
