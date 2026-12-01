import { homedir } from "node:os";
import path from "node:path";
import { Command } from "commander";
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
}

type HistoryResult = LarkHistoryCommandResult;
const schema: OutputSchema<HistoryResult> = {
  idField: (result) => result.context.invocationId,
  columns: [{ header: "历史", field: (result) => result.context.invocationId }],
  renderHuman: (result) => JSON.stringify(result.data, null, 2),
};

export async function runLarkHistoryCommand(
  operation: "index" | "message" | "quote" | "attachment",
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
      .allowExcessArguments(false);
  }
  options(history.command("index").description("读取有界摘要索引"))
    .option("--limit <count>", "消息数（1-100，默认 30）")
    .option("--cursor <cursor>", "上一页返回的 nextCursor")
    .action(
      withOutput((opts: HistoryOptions, _command: Command) => runLarkHistoryCommand("index", opts)),
    );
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
