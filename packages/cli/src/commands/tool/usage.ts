import { Command } from "commander";
import { homedir } from "node:os";
import { join } from "node:path";
import { InvocationLedger, InvocationScopeSchema } from "@getpaseo/server/extensions";
import { registerUsageAnalytics } from "./usage-analytics.js";

/** Local deterministic administration; defaults to JSON for Unix composition. */
export function registerUsageTool(tool: Command): void {
  const usage = tool.command("usage").description("查看调用账本并管理调用次数限额");
  const ledger = (command: Command) =>
    new InvocationLedger(
      command.optsWithGlobals<{ home?: string }>().home ??
        process.env.PASEO_HOME ??
        join(homedir(), ".paseo"),
    );
  const action = (run: () => Promise<unknown>) =>
    Promise.resolve()
      .then(run)
      .then((value) => {
        return void process.stdout.write(`${JSON.stringify(value)}\n`);
      })
      .catch((error: unknown) => {
        process.stderr.write(
          `${JSON.stringify({ error: error instanceof Error ? error.message : "调用账本操作失败" })}\n`,
        );
        process.exitCode = 1;
      });
  registerUsageAnalytics(usage, ledger, action);
  usage
    .command("ls")
    .description("查看最近 5000 次调用及当前限额")
    .option("--json", "输出 JSON")
    .action((_options, command: Command) => action(() => ledger(command).snapshot()));
  usage
    .command("limit")
    .description("设置按 agent/session/bot/user/workspace 归属的调用次数上限")
    .requiredOption("--scope <scope>", "agent、session、bot、user 或 workspace")
    .requiredOption("--subject <id>", "对应归属 ID")
    .requiredOption("--max-calls <count>", "每个窗口最多调用次数，0 为禁用")
    .option("--window-seconds <seconds>", "窗口秒数", "86400")
    .option("--json", "输出 JSON")
    .action((options, command: Command) =>
      action(async () => {
        const limit = {
          scope: InvocationScopeSchema.parse(options.scope),
          subject: options.subject,
          maxCalls: Number(options.maxCalls),
          windowMs: Number(options.windowSeconds) * 1000,
        };
        await ledger(command).setLimit(limit);
        return { ok: true, limit };
      }),
    );
  usage
    .command("unlimit")
    .description("移除一项调用次数限额")
    .requiredOption("--scope <scope>", "归属类型")
    .requiredOption("--subject <id>", "归属 ID")
    .option("--json", "输出 JSON")
    .action((options, command: Command) =>
      action(async () => {
        await ledger(command).removeLimit(
          InvocationScopeSchema.parse(options.scope),
          options.subject,
        );
        return { ok: true };
      }),
    );
}
