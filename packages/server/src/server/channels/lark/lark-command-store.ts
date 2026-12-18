import { randomUUID } from "node:crypto";
import { parseLarkAnswerCardActions } from "@getpaseo/protocol/channel/lark/answer-card-actions";
import { assertCandidateListSingleProviderForWrite } from "@getpaseo/protocol/model-scenarios";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import {
  LarkCommandConfigCreateInputSchema,
  LarkCommandConfigSchema,
  LarkCommandConfigUpdateInputSchema,
  LarkCommandExecutionCreateInputSchema,
  LarkCommandExecutionSchema,
  LarkCommandExecutionUpdateInputSchema,
  type LarkCommandConfig,
  type LarkCommandConfigCreateInput,
  type LarkCommandConfigUpdateInput,
  type LarkCommandExecution,
  type LarkCommandExecutionCreateInput,
  type LarkCommandExecutionUpdateInput,
} from "@getpaseo/protocol/channel/lark/command-types";
import { StoreOperations, pathExists, writePrivateBinaryAtomic } from "../async-storage.js";
import { ensurePrivateFileAsync, writePrivateFileAtomic } from "../../private-files.js";
import {
  larkTaskIdentityKey,
  type LarkTaskIdentity,
} from "@getpaseo/protocol/channel/lark/task-identity";
import {
  commandIdentity,
  commandIdentityKey,
  commandSourceKey,
  mergeLarkCommandConfigUpdate,
} from "./lark-command-config.js";

const ConfigFileSchema = z.object({
  version: z.literal(1),
  configs: z.array(LarkCommandConfigSchema),
});
const ExecutionFileSchema = z.object({
  version: z.literal(1),
  executions: z.array(LarkCommandExecutionSchema),
  sources: z.array(z.string()).optional(),
});
const LegacyBotSourceKeySchema = z.tuple([z.string().startsWith("bot:"), z.string(), z.string()]);

export interface ListLarkCommandExecutionsInput {
  configId?: string;
  botId?: string;
  identity?: LarkTaskIdentity;
}

export interface MutateLarkCommandExecutionsInput {
  configId?: string;
  executionIds: string[];
}

export class LarkCommandStoreError extends Error {
  constructor(
    public readonly reason:
      | "invalid_command"
      | "reserved_command"
      | "duplicate_command"
      | "config_not_found",
    public readonly command: string,
    identityType: LarkTaskIdentity["type"] = "bot",
  ) {
    const messages = {
      invalid_command: "指令格式无效：请使用字母开头的 1 至 32 个字母、数字、下划线或短横线",
      reserved_command: "/help 是保留指令，请使用其他指令名",
      duplicate_command: `同一${identityType === "user" ? "个人账号" : "机器人"}已存在 /${command} 指令任务（停用任务也占用指令名）`,
      config_not_found: "指令任务不存在，请返回列表重新选择",
    };
    super(messages[reason]);
    this.name = "LarkCommandStoreError";
  }
}

function normalizeCommand(value: string): string {
  const command = value.trim().replace(/^\//u, "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9_-]{0,31}$/u.test(command)) {
    throw new LarkCommandStoreError("invalid_command", command);
  }
  if (command === "help") throw new LarkCommandStoreError("reserved_command", command);
  return command;
}

export class LarkCommandStore {
  private readonly operations = new StoreOperations();
  private readonly configFilePath: string;
  private readonly executionFilePath: string;
  private loaded = false;
  private configs: LarkCommandConfig[] = [];
  private executions: LarkCommandExecution[] = [];
  private sources = new Set<string>();

  constructor(paseoHome: string) {
    this.configFilePath = path.join(paseoHome, "channels", "lark-command-tasks.json");
    this.executionFilePath = path.join(paseoHome, "channels", "lark-command-executions.json");
  }

  static async open(paseoHome: string): Promise<LarkCommandStore> {
    const store = new LarkCommandStore(paseoHome);
    await store.initialize();
    return store;
  }

  async initialize(): Promise<void> {
    await this.operations.run(async () => {
      if (this.loaded) return;
      if (await pathExists(this.configFilePath)) {
        await ensurePrivateFileAsync(this.configFilePath);
        this.configs = ConfigFileSchema.parse(
          JSON.parse(await readFile(this.configFilePath, "utf8")),
        ).configs;
        this.configs = this.configs.map((config) => ({
          ...config,
          command: normalizeCommand(config.command),
        }));
        const ids = new Set<string>();
        for (const config of this.configs) {
          if (ids.has(config.id)) throw new Error(`Duplicate Lark command config ID: ${config.id}`);
          ids.add(config.id);
          this.assertUnique(config);
        }
      }
      if (await pathExists(this.executionFilePath)) {
        await ensurePrivateFileAsync(this.executionFilePath);
        const file = ExecutionFileSchema.parse(
          JSON.parse(await readFile(this.executionFilePath, "utf8")),
        );
        this.executions = file.executions;
        this.sources = new Set(file.sources ?? []);
        // COMPAT(lark-bot-command-source): added in v0.19.2, remove after 2027-06-17.
        // Deleted records leave only the identity/config/message claim from prior releases.
        for (const source of file.sources ?? []) {
          const legacy = LegacyBotSourceKeySchema.safeParse(JSON.parse(source));
          if (legacy.success)
            this.sources.add(JSON.stringify([legacy.data[0].slice(4), legacy.data[2]]));
        }
        const ids = new Set<string>();
        for (const execution of this.executions) {
          if (ids.has(execution.id))
            throw new Error(`Duplicate Lark command execution ID: ${execution.id}`);
          ids.add(execution.id);
        }
      }
      this.loaded = true;
    });
  }

  list(): LarkCommandConfig[] {
    this.ensureLoaded();
    return structuredClone(this.configs).sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    );
  }

  get(id: string): LarkCommandConfig | null {
    this.ensureLoaded();
    const config = this.configs.find((entry) => entry.id === id);
    return config ? structuredClone(config) : null;
  }

  async create(input: LarkCommandConfigCreateInput, now: string): Promise<LarkCommandConfig> {
    input = structuredClone(input);
    return this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = LarkCommandConfigCreateInputSchema.parse(input);
      if (parsed.answerCardActions != null) parseLarkAnswerCardActions(parsed.answerCardActions);
      assertCandidateListSingleProviderForWrite(parsed.target?.models);
      const command = normalizeCommand(parsed.command);
      this.assertUnique({ ...parsed, command });
      const config = LarkCommandConfigSchema.parse({
        ...parsed,
        command,
        id: randomUUID(),
        createdAt: now,
        updatedAt: now,
      });
      await this.persistConfigs([...this.configs, config]);
      return structuredClone(config);
    });
  }

  private assertUnique(input: {
    botId?: string;
    identity?: LarkTaskIdentity;
    command: string;
    id?: string;
  }): void {
    const identity = commandIdentityKey(input);
    const duplicate = this.configs.some(
      (entry) =>
        entry.id !== input.id &&
        commandIdentityKey(entry) === identity &&
        entry.command === input.command,
    );
    if (duplicate)
      throw new LarkCommandStoreError(
        "duplicate_command",
        input.command,
        commandIdentity(input).type,
      );
  }

  async update(
    id: string,
    input: LarkCommandConfigUpdateInput,
    now: string,
  ): Promise<LarkCommandConfig | null> {
    input = structuredClone(input);
    return this.operations.run(async () => {
      this.ensureLoaded();
      const current = this.get(id);
      if (!current) return null;
      const parsed = LarkCommandConfigUpdateInputSchema.parse(input);
      if (parsed.answerCardActions != null) parseLarkAnswerCardActions(parsed.answerCardActions);
      const updated = LarkCommandConfigSchema.parse({
        ...mergeLarkCommandConfigUpdate(current, parsed),
        id,
        createdAt: current.createdAt,
        updatedAt: now,
      });
      updated.command = normalizeCommand(updated.command);
      assertCandidateListSingleProviderForWrite(updated.target?.models, current.target?.models);
      this.assertUnique(updated);
      await this.persistConfigs(this.configs.map((entry) => (entry.id === id ? updated : entry)));
      return structuredClone(updated);
    });
  }

  async delete(id: string): Promise<boolean> {
    return this.operations.run(async () => {
      this.ensureLoaded();
      const configs = this.configs.filter((entry) => entry.id !== id);
      if (configs.length === this.configs.length) return false;
      await this.persistConfigs(configs);
      return true;
    });
  }

  private ensureLoaded(): void {
    this.operations.assertAvailable();
    if (!this.loaded)
      throw new Error("LarkCommandStore is not loaded; await LarkCommandStore.open()");
  }

  listExecutions(input: ListLarkCommandExecutionsInput = {}): LarkCommandExecution[] {
    this.ensureLoaded();
    const executions = this.executions.filter((entry) => {
      const matchesConfig = input.configId === undefined || entry.configId === input.configId;
      const matchesBot =
        input.botId === undefined ||
        commandIdentityKey(entry.configurationSnapshot) === `bot:${input.botId}`;
      const matchesIdentity =
        !input.identity ||
        commandIdentityKey(entry.configurationSnapshot) === larkTaskIdentityKey(input.identity);
      return matchesConfig && matchesBot && matchesIdentity;
    });
    return structuredClone(executions).sort((left, right) =>
      right.createdAt.localeCompare(left.createdAt),
    );
  }

  getExecution(id: string): LarkCommandExecution | null {
    this.ensureLoaded();
    const execution = this.executions.find((entry) => entry.id === id);
    return execution ? structuredClone(execution) : null;
  }

  async createExecution(
    input: LarkCommandExecutionCreateInput,
    now: string,
    configurationSnapshot?: LarkCommandConfig,
  ): Promise<LarkCommandExecution> {
    return (await this.createExecutionRecord(input, now, configurationSnapshot, false))!;
  }

  async admitExecution(
    input: LarkCommandExecutionCreateInput,
    now: string,
    configurationSnapshot: LarkCommandConfig,
  ): Promise<LarkCommandExecution | null> {
    return this.createExecutionRecord(input, now, configurationSnapshot, true);
  }

  private async createExecutionRecord(
    input: LarkCommandExecutionCreateInput,
    now: string,
    configurationSnapshot: LarkCommandConfig | undefined,
    claimSource: boolean,
  ): Promise<LarkCommandExecution | null> {
    input = structuredClone(input);
    configurationSnapshot = configurationSnapshot && structuredClone(configurationSnapshot);
    return this.operations.run(async () => {
      this.ensureLoaded();
      const parsed = LarkCommandExecutionCreateInputSchema.parse(input);
      const config = configurationSnapshot
        ? LarkCommandConfigSchema.parse(configurationSnapshot)
        : this.get(parsed.configId);
      if (config && config.id !== parsed.configId)
        throw new LarkCommandStoreError("config_not_found", parsed.configId);
      if (!config) {
        // Removed configs can replay history, but live configs use their current bot identity.
        const previous = this.executions.find(
          (entry) => entry.configId === parsed.configId && entry.messageId === parsed.messageId,
        );
        if (previous) return structuredClone(previous);
        throw new LarkCommandStoreError("config_not_found", parsed.configId);
      }
      const source = commandSourceKey(config, parsed.messageId);
      const existing = this.executions.find(
        (entry) => commandSourceKey(entry.configurationSnapshot, entry.messageId) === source,
      );
      if (claimSource && (existing || this.sources.has(source))) return null;
      if (existing) return structuredClone(existing);
      const execution = LarkCommandExecutionSchema.parse({
        ...parsed,
        id: randomUUID(),
        configurationSnapshot: config,
        status: "pending",
        agentId: null,
        result: null,
        error: null,
        startedAt: null,
        completedAt: null,
        replyMessageId: null,
        createdAt: now,
        updatedAt: now,
      });
      await this.persistExecutions(
        [...this.executions, execution],
        claimSource ? new Set([...this.sources, source]) : this.sources,
      );
      return structuredClone(execution);
    });
  }

  async updateExecution(
    id: string,
    input: LarkCommandExecutionUpdateInput,
    now: string,
  ): Promise<LarkCommandExecution | null> {
    input = structuredClone(input);
    return this.operations.run(async () => {
      this.ensureLoaded();
      const current = this.getExecution(id);
      if (!current) return null;
      const parsed = LarkCommandExecutionUpdateInputSchema.parse(input);
      const changes = Object.fromEntries(
        Object.entries(parsed).filter(([, value]) => value !== undefined),
      );
      const updated = LarkCommandExecutionSchema.parse({ ...current, ...changes, updatedAt: now });
      await this.persistExecutions(
        this.executions.map((entry) => (entry.id === id ? updated : entry)),
      );
      return structuredClone(updated);
    });
  }

  private async persistExecutions(
    executions: LarkCommandExecution[],
    sources = this.sources,
  ): Promise<void> {
    const parsed = ExecutionFileSchema.parse({
      version: 1,
      executions,
      ...(sources.size ? { sources: [...sources] } : {}),
    });
    // The claim and pending record share one synced atomic replacement before any Agent work.
    await writePrivateBinaryAtomic(
      this.executionFilePath,
      Buffer.from(JSON.stringify(parsed, null, 2)),
    );
    this.executions = parsed.executions;
    this.sources = new Set(parsed.sources ?? []);
  }

  async pauseExecutions(
    input: MutateLarkCommandExecutionsInput,
    now: string,
    activeExecutionIds: string[] = [],
  ): Promise<string[]> {
    input = structuredClone(input);
    const activeIds = new Set(activeExecutionIds);
    return this.operations.run(async () => {
      this.ensureLoaded();
      const ids = new Set(input.executionIds);
      const pausedIds: string[] = [];
      const executions = this.executions.map((entry) => {
        const inScope = input.configId === undefined || entry.configId === input.configId;
        const active =
          entry.status === "pending" || entry.status === "running" || activeIds.has(entry.id);
        if (!inScope || !active || !ids.has(entry.id)) return entry;
        pausedIds.push(entry.id);
        return LarkCommandExecutionSchema.parse({ ...entry, status: "paused", updatedAt: now });
      });
      if (pausedIds.length) await this.persistExecutions(executions);
      return pausedIds;
    });
  }

  async deleteExecutions(input: MutateLarkCommandExecutionsInput): Promise<string[]> {
    input = structuredClone(input);
    return this.operations.run(async () => {
      this.ensureLoaded();
      const ids = new Set(input.executionIds);
      const deletedIds: string[] = [];
      const executions = this.executions.filter((entry) => {
        const inScope = input.configId === undefined || entry.configId === input.configId;
        if (!inScope || !ids.has(entry.id)) return true;
        deletedIds.push(entry.id);
        return false;
      });
      if (deletedIds.length)
        await this.persistExecutions(
          executions,
          new Set([
            ...this.sources,
            ...this.executions
              .filter((entry) => deletedIds.includes(entry.id))
              .map((entry) => commandSourceKey(entry.configurationSnapshot, entry.messageId)),
          ]),
        );
      return deletedIds;
    });
  }

  private async persistConfigs(configs: LarkCommandConfig[]): Promise<void> {
    const parsed = ConfigFileSchema.parse({ version: 1, configs });
    await writePrivateFileAtomic(this.configFilePath, JSON.stringify(parsed, null, 2));
    this.configs = parsed.configs;
  }
}
