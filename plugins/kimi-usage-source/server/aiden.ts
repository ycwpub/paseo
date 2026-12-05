import { readFile } from "node:fs/promises";
import { z } from "zod";
import { unavailable, type UsageReport } from "@getpaseo/plugin/server/usage";
import { runUsageCommand, usageCommandError, type UsageCommandRunner } from "./command.js";
import { collectAidenUsageMetrics } from "./aiden-usage-metrics.js";
import { AidenUsageCacheSchema, writeUsageCache } from "./cache.js";

const AIDEN_COMMAND_TIMEOUT_MS = 20_000;
const AIDEN_COMMAND_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const AIDEN_USAGE_UNAVAILABLE_MESSAGE = "Aiden 暂无可展示的用量数据。";
const AIDEN_LOGIN_MESSAGE = "Aiden 登录状态不可用，请先在终端完成 Aiden 登录后重试。";
const AIDEN_NOT_INSTALLED_MESSAGE = "未检测到 Aiden CLI，请先安装 Aiden 或配置 AIDEN_BIN。";
const AIDEN_GENERIC_ERROR_MESSAGE = "暂时无法获取 Aiden 用量，请稍后重试。";
const AIDEN_CACHE_STATUS_DETAIL_ID = "aiden-cache-status";

const ApiNumberSchema = z.coerce.number().finite();
type AvailableUsage = Extract<UsageReport, { status: "available" }>;

const AidenQuotaSchema = z
  .object({
    available_tokens: ApiNumberSchema.optional(),
    available_percent: ApiNumberSchema.optional(),
    reset_time: z.string().nullish(),
    reset_time_ms: ApiNumberSchema.optional(),
    window_hours: ApiNumberSchema.optional(),
  })
  .nullish();

const AidenPtuSchema = z
  .object({
    product_name: z.string().optional(),
    available_percent: ApiNumberSchema.optional(),
    occupancy_percent: ApiNumberSchema.optional(),
  })
  .nullish();

const AidenCapacitySchema = z
  .object({
    usage_percent: ApiNumberSchema.optional(),
    occupancy_percent: ApiNumberSchema.optional(),
    queued: ApiNumberSchema.optional(),
  })
  .nullish();

const AidenModelSchema = z.object({
  id: z.string(),
  quota: AidenQuotaSchema,
  ptu: AidenPtuSchema,
  capacity: AidenCapacitySchema,
});

const AidenModelsResponseSchema = z.object({
  fetched_at: z.string().optional(),
  models: z.array(AidenModelSchema),
});

interface AidenQuotaProviderOptions {
  command?: string;
  runCommand?: UsageCommandRunner;
  cacheFilePath?: string;
}

interface AidenQuotaProviderIdentity {
  providerId: "aiden-codex" | "aiden-claude";
  displayName: "Aiden Codex" | "Aiden Claude";
  cliFlag: "--codex" | "--claude";
}

class AidenQuotaProvider {
  readonly providerId: AidenQuotaProviderIdentity["providerId"];
  readonly displayName: AidenQuotaProviderIdentity["displayName"];

  private readonly cliFlag: AidenQuotaProviderIdentity["cliFlag"];
  private readonly command: string;
  private readonly runCommand: UsageCommandRunner;
  private readonly cacheFilePath: string | null;
  private cacheLoaded = false;
  private lastSuccessfulUsage: AvailableUsage | null = null;

  constructor(identity: AidenQuotaProviderIdentity, options: AidenQuotaProviderOptions) {
    this.providerId = identity.providerId;
    this.displayName = identity.displayName;
    this.cliFlag = identity.cliFlag;
    this.command = options.command ?? process.env["AIDEN_BIN"] ?? "aiden";
    this.runCommand = options.runCommand ?? runUsageCommand;
    this.cacheFilePath = options.cacheFilePath ?? null;
  }

  async fetchUsage(): Promise<UsageReport> {
    await this.loadCachedUsage();

    let stdout: string;
    try {
      ({ stdout } = await this.runCommand(
        this.command,
        ["x", "models", "--json", this.cliFlag, "--timeout", "15000"],
        {
          timeoutMs: AIDEN_COMMAND_TIMEOUT_MS,
          maxBufferBytes: AIDEN_COMMAND_MAX_BUFFER_BYTES,
        },
      ));
    } catch (error) {
      const message = usageCommandError(error);
      return this.fallbackUsage(message);
    }

    let response: z.infer<typeof AidenModelsResponseSchema>;
    try {
      response = AidenModelsResponseSchema.parse(JSON.parse(stdout));
    } catch {
      return this.fallbackUsage(AIDEN_GENERIC_ERROR_MESSAGE);
    }

    if (response.models.length === 0) {
      return this.fallbackUsage(AIDEN_USAGE_UNAVAILABLE_MESSAGE);
    }

    const { windows, balances, details } = collectAidenUsageMetrics(response.models);

    if (windows.length === 0 && balances.length === 0 && details.length === 0) {
      return this.fallbackUsage(AIDEN_USAGE_UNAVAILABLE_MESSAGE);
    }

    const usage: AvailableUsage = {
      status: "available",
      observedAt: response.fetched_at,
      windows,
      balances,
      details,
    };
    this.lastSuccessfulUsage = usage;
    await this.persistCachedUsage(usage);
    return usage;
  }

  private fallbackUsage(rawMessage: string): UsageReport {
    if (this.lastSuccessfulUsage) {
      return {
        ...this.lastSuccessfulUsage,
        details: [
          ...(this.lastSuccessfulUsage.details ?? []).filter(
            (detail) => detail.id !== AIDEN_CACHE_STATUS_DETAIL_ID,
          ),
          {
            id: AIDEN_CACHE_STATUS_DETAIL_ID,
            label: "数据状态",
            value: "暂时显示最近一次成功获取的数据",
            tone: "warning",
          },
        ],
      };
    }

    const message = friendlyAidenUsageError(rawMessage);
    if (message === AIDEN_USAGE_UNAVAILABLE_MESSAGE || message === AIDEN_LOGIN_MESSAGE) {
      return unavailable({ kind: "no_quota", detail: message });
    }
    return { status: "error", error: message };
  }

  private async loadCachedUsage(): Promise<void> {
    if (this.cacheLoaded) return;
    this.cacheLoaded = true;
    if (!this.cacheFilePath) return;

    try {
      const parsed = AidenUsageCacheSchema.parse(
        JSON.parse(await readFile(this.cacheFilePath, "utf8")),
      );
      if (parsed.usage.providerId === this.providerId) {
        this.lastSuccessfulUsage = {
          status: "available",
          observedAt: parsed.usage.observedAt ?? parsed.usage.fetchedAt ?? undefined,
          windows: parsed.usage.windows,
          balances: parsed.usage.balances,
          details: parsed.usage.details,
        };
      }
    } catch {
      // A missing or invalid cache never prevents a fresh CLI reading.
    }
  }

  private async persistCachedUsage(usage: AvailableUsage): Promise<void> {
    if (!this.cacheFilePath) return;
    try {
      await writeUsageCache(this.cacheFilePath, {
        version: 1,
        usage: { ...usage, providerId: this.providerId },
      });
    } catch {
      // Keep the successful in-memory reading even if the disk cache is not writable.
    }
  }
}

function friendlyAidenUsageError(message: string): string {
  if (message === AIDEN_USAGE_UNAVAILABLE_MESSAGE) {
    return message;
  }
  const normalized = message.toLowerCase();
  if (
    normalized.includes("empty model list") ||
    normalized.includes("未返回可用模型") ||
    normalized.includes("no models")
  ) {
    return AIDEN_USAGE_UNAVAILABLE_MESSAGE;
  }
  if (
    normalized.includes("login") ||
    normalized.includes("auth") ||
    normalized.includes("device_code") ||
    normalized.includes("no tty") ||
    normalized.includes("登录")
  ) {
    return AIDEN_LOGIN_MESSAGE;
  }
  if (
    normalized.includes("enoent") ||
    normalized.includes("not found") ||
    normalized.includes("未找到命令")
  ) {
    return AIDEN_NOT_INSTALLED_MESSAGE;
  }
  return AIDEN_GENERIC_ERROR_MESSAGE;
}

export class AidenCodexQuotaProvider extends AidenQuotaProvider {
  constructor(options: AidenQuotaProviderOptions) {
    super(
      {
        providerId: "aiden-codex",
        displayName: "Aiden Codex",
        cliFlag: "--codex",
      },
      options,
    );
  }
}

export class AidenClaudeQuotaProvider extends AidenQuotaProvider {
  constructor(options: AidenQuotaProviderOptions) {
    super(
      {
        providerId: "aiden-claude",
        displayName: "Aiden Claude",
        cliFlag: "--claude",
      },
      options,
    );
  }
}
