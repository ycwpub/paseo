import { homedir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import { runLocalLarkDispatch, type LarkDispatchCommandResult } from "@getpaseo/server/extensions";
import {
  withOutput,
  type CommandOptions,
  type ListResult,
  type OutputSchema,
  type SingleResult,
} from "../../output/index.js";
import { addJsonOption } from "../../utils/command-options.js";

interface DispatchOptions extends CommandOptions {
  home?: string;
  principal?: string;
  sessionId?: string;
  returnAddress?: string;
  botId?: string;
  appId?: string;
  chatId?: string;
  deliveryId?: string;
  sourceMessageId?: string;
  sourceChatId?: string;
  taskId?: string;
}

type RegisterData = Extract<LarkDispatchCommandResult, { operation: "register" }>;
type GetData = Extract<LarkDispatchCommandResult, { operation: "get" }>;
type DispatchRecord = Extract<LarkDispatchCommandResult, { operation: "list" }>["records"][number];

function paseoHome(options: DispatchOptions): string {
  return path.resolve(options.home ?? process.env.PASEO_HOME ?? path.join(homedir(), ".paseo"));
}

/**
 * reporter principal 的身份来源与 `lark history` 一致：默认取 Paseo 注入的
 * PASEO_AGENT_IDENTITY / PASEO_AGENT_ID，仅当二者都缺失时才要求显式传入 --principal。
 */
function reporterPrincipal(options: DispatchOptions): string {
  const principal =
    options.principal?.trim() ||
    process.env.PASEO_AGENT_IDENTITY?.trim() ||
    process.env.PASEO_AGENT_ID?.trim();
  if (!principal)
    throw {
      code: "MISSING_AGENT_CONTEXT",
      message:
        "派单登记需要 reporter principal：--principal 或 PASEO_AGENT_IDENTITY / PASEO_AGENT_ID",
    };
  return principal;
}

const registerSchema: OutputSchema<RegisterData> = {
  idField: (result) => result.dispatchId,
  columns: [
    { header: "派单", field: (result) => result.dispatchId },
    { header: "状态", field: (result) => result.record.status },
  ],
  renderHuman: (result) => JSON.stringify(result.data, null, 2),
};

const getSchema: OutputSchema<GetData> = {
  idField: (result) => result.dispatchId,
  columns: [
    { header: "派单", field: (result) => result.dispatchId },
    { header: "状态", field: (result) => result.record.status },
  ],
  renderHuman: (result) => JSON.stringify(result.data, null, 2),
};

const listSchema: OutputSchema<DispatchRecord> = {
  idField: (record) => record.dispatchId,
  columns: [
    { header: "派单", field: (record) => record.dispatchId },
    { header: "状态", field: (record) => record.status },
    { header: "任务", field: (record) => record.taskId },
  ],
  renderHuman: (result) => JSON.stringify(result.data, null, 2),
};

function fail(error: unknown, fallback: string): never {
  const known = error instanceof Error ? error.message : "";
  const safe = known.startsWith("Lark dispatch") ? known : fallback;
  throw { code: "LARK_DISPATCH_FAILED", message: safe };
}

async function runRegister(options: DispatchOptions): Promise<SingleResult<RegisterData>> {
  try {
    const result = runLocalLarkDispatch({
      operation: "register",
      paseoHome: paseoHome(options),
      source: {
        principal: reporterPrincipal(options),
        sessionId: options.sessionId ?? "",
        returnAddress: options.returnAddress ?? "",
      },
      target: {
        botId: options.botId ?? "",
        appId: options.appId ?? "",
        chatId: options.chatId ?? "",
        deliveryId: options.deliveryId ?? "",
        sourceMessageId: options.sourceMessageId,
        sourceChatId: options.sourceChatId,
      },
      taskId: options.taskId ?? "",
    });
    return { type: "single" as const, data: result, schema: registerSchema };
  } catch (error) {
    return fail(error, "派单登记失败，请检查参数后重试");
  }
}

async function runGet(
  dispatchId: string,
  options: DispatchOptions,
): Promise<SingleResult<GetData>> {
  try {
    const result = runLocalLarkDispatch({
      operation: "get",
      paseoHome: paseoHome(options),
      dispatchId,
    });
    return { type: "single" as const, data: result, schema: getSchema };
  } catch (error) {
    return fail(error, "派单不存在或参数无效");
  }
}

async function runList(options: DispatchOptions): Promise<ListResult<DispatchRecord>> {
  try {
    const result = runLocalLarkDispatch({
      operation: "list",
      paseoHome: paseoHome(options),
    });
    return { type: "list" as const, data: result.records, schema: listSchema };
  } catch (error) {
    return fail(error, "派单查询失败，请稍后重试");
  }
}

/** `lark dispatch register|get|list` 子命令；由 cli.ts 挂到既有的 lark 命令下。 */
export function createLarkDispatchCommand(): Command {
  const dispatch = new Command("dispatch").description("派单登记与查询");
  function options(command: Command): Command {
    return addJsonOption(command)
      .option("--home <path>", "Paseo home 路径")
      .allowExcessArguments(false);
  }
  options(dispatch.command("register").description("登记一条派单并返回 capability"))
    .option(
      "--principal <id>",
      "reporter principal（默认取 PASEO_AGENT_IDENTITY / PASEO_AGENT_ID）",
    )
    .requiredOption("--session-id <id>", "来源会话 ID")
    .requiredOption("--return-address <address>", "回执回传地址")
    .requiredOption("--bot-id <id>", "目标 bot ID")
    .requiredOption("--app-id <id>", "目标 app ID")
    .requiredOption("--chat-id <id>", "目标 chat ID")
    .requiredOption("--delivery-id <id>", "目标投递 ID")
    .option("--source-message-id <id>", "目标来源消息 ID")
    .option("--source-chat-id <id>", "目标来源 chat ID")
    .requiredOption("--task-id <id>", "任务 ID")
    .action(withOutput((opts: DispatchOptions, _command: Command) => runRegister(opts)));
  options(
    dispatch.command("get").description("按 dispatchId 查询派单").argument("<dispatch-id>"),
  ).action(
    withOutput((dispatchId: string, opts: DispatchOptions, _command: Command) =>
      runGet(dispatchId, opts),
    ),
  );
  options(dispatch.command("list").description("列出当前非终态派单")).action(
    withOutput((opts: DispatchOptions, _command: Command) => runList(opts)),
  );
  return dispatch;
}
