import { InvalidArgumentError, type Command } from "commander";
import type { RunLivenessConfig } from "@getpaseo/protocol/run-liveness-messages";
import { connectToDaemon } from "../../utils/client.js";
import { withOutput, type CommandOptions, type OutputSchema } from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";

interface Options extends CommandOptions {
  enable?: boolean;
  disable?: boolean;
  inactivityMs?: number;
  checkIntervalMs?: number;
}
function positiveInterval(value: string): number {
  const interval = Number(value);
  if (!Number.isSafeInteger(interval) || interval <= 0 || interval > 86_400_000)
    throw new InvalidArgumentError("Use positive integer milliseconds, at most 24h.");
  return interval;
}
const schema: OutputSchema<RunLivenessConfig> = {
  idField: "enabled",
  columns: [
    { header: "ENABLED", field: "enabled" },
    { header: "INACTIVITY MS", field: "inactivityMs" },
    { header: "CHECK INTERVAL MS", field: "checkIntervalMs" },
  ],
};
export function registerLivenessCommand(agent: Command): void {
  addJsonAndDaemonHostOptions(
    agent
      .command("liveness")
      .description("Query or configure daemon-local no-progress reminders")
      .option("--enable", "Enable reminders")
      .option("--disable", "Disable reminders")
      .option(
        "--inactivity-ms <milliseconds>",
        "Positive inactivity threshold (at most 24h)",
        positiveInterval,
      )
      .option(
        "--check-interval-ms <milliseconds>",
        "Positive daemon timer interval (at most 24h)",
        positiveInterval,
      ),
  ).action(
    withOutput(async (options: Options, _command: Command) => {
      if (options.enable && options.disable)
        throw new Error("--enable and --disable are mutually exclusive");
      const client = await connectToDaemon({ target: options.daemonTarget });
      try {
        const { config } = await client.getRunLivenessConfig();
        const changed =
          options.enable ||
          options.disable ||
          options.inactivityMs !== undefined ||
          options.checkIntervalMs !== undefined;
        let enabled = config.enabled;
        if (options.enable) enabled = true;
        if (options.disable) enabled = false;
        const result = changed
          ? (
              await client.configureRunLiveness({
                enabled,
                inactivityMs: options.inactivityMs ?? config.inactivityMs,
                checkIntervalMs: options.checkIntervalMs ?? config.checkIntervalMs,
              })
            ).config
          : config;
        return { type: "single" as const, data: result, schema };
      } finally {
        await client.close();
      }
    }),
  );
}
