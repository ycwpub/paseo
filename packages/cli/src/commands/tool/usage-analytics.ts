import type { Command } from "commander";
import type { InvocationLedger } from "@getpaseo/server/extensions";
import { MonthlyBudgetSchema, UsageQuerySchema } from "@getpaseo/protocol/usage/usage-messages";

function utcEpoch(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(raw)) {
    const value = Date.parse(raw);
    if (Number.isFinite(value) && new Date(value).toISOString().slice(0, 19) === raw.slice(0, 19))
      return value;
  }
  throw new Error("日期必须是 UTC ISO 时间（含 Z）或非负 epoch 毫秒");
}

/** Adapters only: the ledger owns aggregation, pricing evidence and persistence. */
export function registerUsageAnalytics(
  usage: Command,
  ledger: (command: Command) => InvocationLedger,
  action: (run: () => Promise<unknown>) => Promise<void>,
): void {
  const jsonErrors = {
    outputError: (message: string, write: (message: string) => void) =>
      write(`${JSON.stringify({ error: message.trim() })}\n`),
  };
  usage
    .command("report")
    .description("查询 UTC [from,to) 调用用量、来源、日趋势和有界会话排行")
    .configureOutput(jsonErrors)
    .showSuggestionAfterError(false)
    .requiredOption("--from <utc>", "UTC ISO 时间（含 Z）或 epoch 毫秒，含起点")
    .requiredOption("--to <utc>", "UTC ISO 时间（含 Z）或 epoch 毫秒，不含终点")
    .option("--provider <id>", "Provider")
    .option("--model <id>", "模型")
    .option("--bot <id>", "Bot")
    .option("--user <id>", "用户")
    .option("--workspace <id>", "Workspace")
    .option("--agent <id>", "Agent")
    .option("--session <id>", "会话")
    .option("--group-by <dimensions>", "逗号分隔的 canonical 维度，最多 7 个且不重复")
    .option(
      "--rank-by <metric>",
      "totalCostUsd、inputTokens、outputTokens 或 calls",
      "totalCostUsd",
    )
    .option("--rank-limit <count>", "会话排行数量，1–100", "10")
    .option("--json", "输出 JSON（默认）")
    .action((options, command: Command) =>
      action(() =>
        ledger(command).report(
          UsageQuerySchema.parse({
            from: utcEpoch(options.from),
            to: utcEpoch(options.to),
            provider: options.provider,
            model: options.model,
            botId: options.bot,
            userId: options.user,
            workspaceId: options.workspace,
            agentId: options.agent,
            sessionId: options.session,
            groupBy:
              options.groupBy === undefined
                ? []
                : options.groupBy.split(",").map((s: string) => s.trim()),
            rankBy: options.rankBy,
            rankLimit: Number(options.rankLimit),
          }),
        ),
      ),
    );
  const budget = usage
    .command("budget")
    .description("UTC 自然月 USD 建议预算，不承诺事前硬停止；估算不等于账单")
    .configureOutput(jsonErrors)
    .showSuggestionAfterError(false);
  budget
    .command("get")
    .description("读取预算、已知费用及覆盖范围")
    .option("--json", "输出 JSON（默认）")
    .action((_options, command: Command) => action(() => ledger(command).getBudget()));
  budget
    .command("set")
    .description("设置正数 USD 预算和最多 16 个不重复正数百分比阈值")
    .requiredOption("--amount-usd <amount>", "正有限数 USD")
    .option("--thresholds <percentages>", "逗号分隔百分比阈值", "80,100")
    .option("--json", "输出 JSON（默认）")
    .action((options, command: Command) =>
      action(async () => {
        const value = MonthlyBudgetSchema.parse({
          amountUsd: Number(options.amountUsd),
          thresholds: options.thresholds === "" ? [] : options.thresholds.split(",").map(Number),
        });
        const store = ledger(command);
        await store.setBudget(value);
        return store.getBudget();
      }),
    );
  budget
    .command("clear")
    .description("清除预算配置，保留累计费用与告警历史")
    .option("--json", "输出 JSON（默认）")
    .action((_options, command: Command) =>
      action(async () => {
        const store = ledger(command);
        await store.clearBudget();
        return store.getBudget();
      }),
    );
  budget
    .command("alerts")
    .description("读取有界告警历史，不认领或发送通知")
    .option("--json", "输出 JSON（默认）")
    .action((_options, command: Command) => action(() => ledger(command).getBudgetAlerts()));
}
