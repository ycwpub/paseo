import { homedir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { z } from "zod";
import { runLocalLarkHistory, type LarkHistoryCommandResult } from "@getpaseo/server/extensions";
import {
  withOutput,
  type CommandOptions,
  type OutputSchema,
  type SingleResult,
} from "../../output/index.js";
import { addJsonOption } from "../../utils/command-options.js";

interface HistoryOptions extends CommandOptions {
  home?: string;
  invocation?: string;
  limit?: string;
  cursor?: string;
  thread?: string;
  scope?: string;
  startTime?: string;
  endTime?: string;
}

const historyTimeSchema = z.union([z.iso.date(), z.iso.datetime({ offset: true, local: true })]);

function parseHistoryScope(value: string | undefined) {
  if (value !== undefined && value !== "topic" && value !== "group")
    throw { code: "INVALID_OPTIONS", message: "--scope 只能是 topic 或 group" };
  return value;
}

function parseHistoryTime(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined;
  const parsed = historyTimeSchema.safeParse(value);
  const timestamp = Date.parse(value);
  if (!parsed.success || !Number.isFinite(timestamp))
    throw { code: "INVALID_OPTIONS", message: `${flag} 需要有效的 ISO 日期或时间` };
  return timestamp;
}

type HistoryResult = LarkHistoryCommandResult;
const schema: OutputSchema<HistoryResult> = {
  idField: (result) => result.context.invocationId,
  columns: [{ header: "历史", field: (result) => result.context.invocationId }],
  renderHuman: (result) => JSON.stringify(result.data, null, 2),
};

export async function runLarkHistoryCommand(
  operation: "index" | "topic" | "group" | "message" | "quote" | "attachment",
  options: HistoryOptions,
  messageId?: string,
  key?: string,
): Promise<SingleResult<HistoryResult>> {
  const agentId = process.env.PASEO_AGENT_ID?.trim();
  if (!agentId)
    throw {
      code: "MISSING_AGENT_CONTEXT",
      message: "飞书历史读取需要当前 Agent 的 PASEO_AGENT_ID",
    };
  if (!options.invocation)
    throw {
      code: "MISSING_INVOCATION_CONTEXT",
      message: "请使用当前飞书消息中的调用 ID",
    };
  const agentIdentityCredential = process.env.PASEO_AGENT_IDENTITY;
  if (!agentIdentityCredential)
    throw {
      code: "MISSING_AGENT_IDENTITY",
      message: "飞书历史读取需要 Paseo 启动时注入的 Agent 身份凭证，请重新启动当前 Agent",
    };
  const scope = parseHistoryScope(options.scope);
  const explicitOperation = operation === "topic" || operation === "group";
  if (explicitOperation && scope !== undefined && scope !== operation)
    throw { code: "INVALID_OPTIONS", message: `${operation} 与 --scope ${scope} 冲突` };
  const startTime = parseHistoryTime(options.startTime, "--start-time");
  const endTime = parseHistoryTime(options.endTime, "--end-time");
  if (startTime !== undefined && endTime !== undefined && startTime > endTime)
    throw { code: "INVALID_OPTIONS", message: "--start-time 不能晚于 --end-time" };
  try {
    return {
      type: "single" as const,
      data: await runLocalLarkHistory({
        operation,
        agentId,
        agentIdentityCredential,
        invocationId: options.invocation,
        paseoHome: path.resolve(
          options.home ?? process.env.PASEO_HOME ?? path.join(homedir(), ".paseo"),
        ),
        messageId,
        key,
        limit: options.limit === undefined ? undefined : Number(options.limit),
        cursor: options.cursor,
        scope,
        threadId: options.thread,
        startTime,
        endTime,
      }),
      schema,
    };
  } catch (error) {
    const known = error instanceof Error ? error.message : "";
    const safe =
      /^(?:Lark |Current Lark |Agent local identity credential|history_scope_unresolved|thread_history_unavailable|message_unavailable|attachment_|Invalid Lark)/u.test(
        known,
      )
        ? known
        : "当前飞书调用上下文不可用或参数无效";
    throw { code: "LARK_HISTORY_FAILED", message: safe };
  }
}

export function createLarkHistoryCommand(): Command {
  const lark = new Command("lark").description("读取当前 Agent 飞书会话上下文");
  const history = lark.command("history").description("只读历史、引用和附件");
  function options(command: Command): Command {
    return addJsonOption(command)
      .requiredOption("--invocation <id>", "当前消息中的调用 ID")
      .option("--home <path>", "当前消息中的 Paseo home")
      .option("--thread <id>", "来源群内的话题 ID（默认当前话题）")
      .option("--scope <scope>", "历史范围：topic 或 group")
      .option("--start-time <date>", "起始时间（ISO 日期或时间）")
      .option("--end-time <date>", "结束时间（ISO 日期或时间）")
      .allowExcessArguments(false);
  }
  for (const [operation, description] of [
    ["index", "读取有界摘要索引（默认来源话题或聊天）"],
    ["topic", "读取话题摘要索引（默认当前话题）"],
    ["group", "读取来源群的全部话题和普通消息摘要索引"],
  ] as const) {
    options(history.command(operation).description(description))
      .option("--limit <count>", "消息数（1-100，默认 30）")
      .option("--cursor <cursor>", "上一页返回的 nextCursor")
      .action(
        withOutput((opts: HistoryOptions, _command: Command) =>
          runLarkHistoryCommand(operation, opts),
        ),
      );
  }
  options(
    history.command("message").description("读取完整消息和卡片").argument("<message-id>"),
  ).action(
    withOutput((messageId: string, opts: HistoryOptions, _command: Command) =>
      runLarkHistoryCommand("message", opts, messageId),
    ),
  );
  options(history.command("quote").description("读取当前消息引用")).action(
    withOutput((opts: HistoryOptions, _command: Command) => runLarkHistoryCommand("quote", opts)),
  );
  options(
    history
      .command("attachment")
      .description("下载消息中已校验的附件")
      .argument("<message-id>")
      .argument("<key>"),
  ).action(
    withOutput((messageId: string, key: string, opts: HistoryOptions, _command: Command) =>
      runLarkHistoryCommand("attachment", opts, messageId, key),
    ),
  );
  return lark;
}
