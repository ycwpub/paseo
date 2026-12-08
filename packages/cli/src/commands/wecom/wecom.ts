import { Command } from "commander";
import type { DaemonClient } from "@getpaseo/client";
import type { WecomChannelConfig } from "@getpaseo/protocol/messages";
import {
  withOutput,
  type CommandOptions,
  type OutputSchema,
  type SingleResult,
} from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { buildDaemonConnectionCommandError, connectToDaemon } from "../../utils/client.js";

interface WecomOptions extends CommandOptions {
  botId?: string;
  secret?: string;
  enabled?: string;
}

const configSchema: OutputSchema<WecomChannelConfig> = {
  idField: (config) => config.botId,
  columns: [
    { header: "BOT ID", field: "botId" },
    { header: "ENABLED", field: "enabled" },
    { header: "HAS SECRET", field: "hasSecret" },
  ],
};

function emptyConfig(): WecomChannelConfig {
  return { botId: "", enabled: false, hasSecret: false };
}

function parseEnabled(raw: string | undefined): boolean {
  if (raw === undefined) {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

async function withClient<T>(
  options: WecomOptions,
  run: (client: DaemonClient) => Promise<T>,
): Promise<T> {
  const client = await connectToDaemon({ target: options.daemonTarget }).catch((error: unknown) => {
    throw buildDaemonConnectionCommandError({ target: options.daemonTarget, error });
  });
  try {
    return await run(client);
  } finally {
    await client.close().catch(() => undefined);
  }
}

async function runStatus(options: WecomOptions): Promise<SingleResult<WecomChannelConfig>> {
  const payload = await withClient(options, (client) => client.getWecomConfig());
  if (payload.error) throw { code: "WECOM_FAILED", message: payload.error };
  return { type: "single", data: payload.config ?? emptyConfig(), schema: configSchema };
}

async function runConfigure(options: WecomOptions): Promise<SingleResult<WecomChannelConfig>> {
  const input = {
    ...(options.botId?.trim() ? { botId: options.botId.trim() } : {}),
    ...(options.secret?.trim() ? { secret: options.secret } : {}),
    ...(options.enabled !== undefined ? { enabled: parseEnabled(options.enabled) } : {}),
  };
  const payload = await withClient(options, (client) => client.setWecomConfig(input));
  if (payload.error) throw { code: "WECOM_FAILED", message: payload.error };
  return { type: "single", data: payload.config ?? emptyConfig(), schema: configSchema };
}

/** `wecom status|configure` 命令；由 cli.ts 挂载为顶层 wecom 命令。 */
export function createWecomCommand(): Command {
  const wecom = new Command("wecom").description("企业微信（aibot）渠道配置");

  addJsonAndDaemonHostOptions(wecom.command("status").description("读取企业微信渠道配置")).action(
    withOutput((opts: WecomOptions, _command: Command) => runStatus(opts)),
  );

  const configure = wecom.command("configure").description("写入企业微信渠道配置");
  addJsonAndDaemonHostOptions(configure)
    .option("--bot-id <id>", "企业微信机器人 Bot ID")
    .option("--secret <secret>", "企业微信机器人 Secret（仅落私有文件，不回显）")
    .option("--enabled <bool>", "是否启用（true/false）")
    .allowExcessArguments(false)
    .action(withOutput((opts: WecomOptions, _command: Command) => runConfigure(opts)));

  return wecom;
}
