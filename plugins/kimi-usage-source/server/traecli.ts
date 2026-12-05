import { z } from "zod";
import {
  windowFromUsedPct,
  type UsageDetail,
  type UsageReport,
  type UsageWindow,
} from "@getpaseo/plugin/server/usage";
import { runUsageCommand, usageCommandError, type UsageCommandRunner } from "./command.js";

const TRAE_COMMAND_TIMEOUT_MS = 20_000;
const TRAE_COMMAND_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
const QUOTA_DESCRIPTION_PATTERN =
  /\bQuota:\s*([0-9]+(?:\.[0-9]+)?)%\s*used(?:,\s*resets\s*([^,]+))?/iu;

const TraeModelSchema = z.object({
  name: z.string(),
  description: z.string().optional(),
});

const TraeModelsSchema = z.array(TraeModelSchema);

interface TraeCliQuotaProviderOptions {
  command?: string;
  runCommand?: UsageCommandRunner;
}

function quotaWindow(model: z.infer<typeof TraeModelSchema>): UsageWindow | null {
  const match = model.description?.match(QUOTA_DESCRIPTION_PATTERN);
  if (!match?.[1]) {
    return null;
  }
  const usedPct = Math.min(100, Math.max(0, Number(match[1])));
  const resetLabel = match[2]?.trim();
  return windowFromUsedPct({
    id: `quota:${model.name}`,
    label: resetLabel ? `${model.name} · ${resetLabel}` : model.name,
    utilizationPct: usedPct,
    tone: usedPct >= 80 ? "warning" : "ok",
  });
}

export class TraeCliQuotaProvider {
  readonly providerId = "traecli";
  readonly displayName = "TRAE CLI";

  private readonly command: string;
  private readonly runCommand: UsageCommandRunner;

  constructor(options: TraeCliQuotaProviderOptions) {
    this.command = options.command ?? process.env["TRAECLI_BIN"] ?? "traecli";
    this.runCommand = options.runCommand ?? runUsageCommand;
  }

  async fetchUsage(): Promise<UsageReport> {
    let stdout: string;
    try {
      ({ stdout } = await this.runCommand(this.command, ["models", "--json"], {
        timeoutMs: TRAE_COMMAND_TIMEOUT_MS,
        maxBufferBytes: TRAE_COMMAND_MAX_BUFFER_BYTES,
      }));
    } catch (error) {
      const message = usageCommandError(error);
      return { status: "error", error: message };
    }

    let models: z.infer<typeof TraeModelsSchema>;
    try {
      models = TraeModelsSchema.parse(JSON.parse(stdout));
    } catch {
      return { status: "error", error: "TRAE CLI 返回了无效的用量数据。" };
    }

    const windows = models.map(quotaWindow).filter((window) => window !== null);
    const details: UsageDetail[] = [
      {
        id: "models",
        label: "模型",
        value: String(models.length),
      },
      {
        id: "quota_models",
        label: "有配额的模型",
        value: String(windows.length),
      },
    ];

    return {
      status: "available",
      windows,
      balances: [],
      details,
    };
  }
}
