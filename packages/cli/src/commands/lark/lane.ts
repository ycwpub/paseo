import { Command, Option } from "commander";
import type { DaemonClient } from "@getpaseo/client";
import type {
  LarkLaneBinding,
  LarkLaneDirectoryPolicy,
  LarkLanePolicy,
  LarkLanePolicyRecord,
} from "@getpaseo/protocol/messages";
import {
  withOutput,
  type CommandOptions,
  type ListResult,
  type OutputSchema,
  type SingleResult,
} from "../../output/index.js";
import { addJsonAndDaemonHostOptions } from "../../utils/command-options.js";
import { buildDaemonConnectionCommandError, connectToDaemon } from "../../utils/client.js";

interface LaneOptions extends CommandOptions {
  botId?: string;
  chatId?: string;
  policy?: LarkLanePolicy;
  directoryPolicy?: LarkLaneDirectoryPolicy;
}

const policySchema: OutputSchema<LarkLanePolicyRecord> = {
  idField: (result) => `${result.botId}:${result.chatId}`,
  columns: [
    { header: "BOT ID", field: "botId" },
    { header: "CHAT ID", field: "chatId" },
    { header: "POLICY", field: "policy" },
    { header: "EPOCH", field: "epoch" },
    { header: "DIRECTORY", field: "directoryPolicy" },
  ],
};

const bindingSchema: OutputSchema<LarkLaneBinding> = {
  idField: (binding) => binding.laneId,
  columns: [
    { header: "LANE ID", field: "laneId" },
    { header: "THREAD ID", field: "threadId" },
    { header: "PRINCIPAL", field: "principalKey" },
    { header: "POLICY", field: "policy" },
    { header: "AGENT ID", field: (binding) => binding.agentId ?? "" },
  ],
};

function resolveBotId(options: LaneOptions): string {
  const botId = options.botId?.trim();
  if (!botId)
    throw {
      code: "MISSING_BOT_ID",
      message: "缺少 --bot-id，请指定飞书机器人 ID",
    };
  return botId;
}

function resolveChatId(options: LaneOptions): string {
  const chatId = options.chatId?.trim();
  if (!chatId)
    throw {
      code: "MISSING_CHAT_ID",
      message: "缺少 --chat-id，请指定飞书群聊 ID",
    };
  return chatId;
}

async function withClient<T>(
  options: LaneOptions,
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

async function runList(options: LaneOptions): Promise<ListResult<LarkLaneBinding>> {
  const botId = resolveBotId(options);
  const chatId = resolveChatId(options);
  const payload = await withClient(options, (client) =>
    client.listLarkLaneBindings({ botId, chatId }),
  );
  if (payload.error) throw { code: "LARK_LANE_FAILED", message: payload.error };
  return { type: "list", data: payload.bindings, schema: bindingSchema };
}

async function runGet(options: LaneOptions): Promise<SingleResult<LarkLanePolicyRecord>> {
  const botId = resolveBotId(options);
  const chatId = resolveChatId(options);
  const payload = await withClient(options, (client) =>
    client.getLarkLanePolicy({ botId, chatId }),
  );
  if (payload.error) throw { code: "LARK_LANE_FAILED", message: payload.error };
  if (!payload.policy) throw { code: "LARK_LANE_FAILED", message: "服务端未返回 lane 策略" };
  return { type: "single", data: payload.policy, schema: policySchema };
}

async function runSet(options: LaneOptions): Promise<SingleResult<LarkLanePolicyRecord>> {
  const botId = resolveBotId(options);
  const chatId = resolveChatId(options);
  const payload = await withClient(options, (client) =>
    client.setLarkLanePolicy({
      botId,
      chatId,
      policy: options.policy ?? "shared",
      directoryPolicy: options.directoryPolicy ?? "isolated",
    }),
  );
  if (payload.error) throw { code: "LARK_LANE_FAILED", message: payload.error };
  if (!payload.policy) throw { code: "LARK_LANE_FAILED", message: "服务端未返回 lane 策略" };
  return { type: "single", data: payload.policy, schema: policySchema };
}

/** `lark lane list|get|set` 子命令；由 cli.ts 挂到既有的 lark 命令下。 */
export function createLarkLaneCommand(): Command {
  const lane = new Command("lane").description("按人独立会话 lane 策略与绑定查询/设置");
  function options(command: Command): Command {
    return addJsonAndDaemonHostOptions(command)
      .requiredOption("--bot-id <id>", "飞书机器人 ID")
      .requiredOption("--chat-id <id>", "飞书群聊 ID")
      .allowExcessArguments(false);
  }
  options(lane.command("list").description("列出指定群聊的 lane 绑定")).action(
    withOutput((opts: LaneOptions, _command: Command) => runList(opts)),
  );
  options(lane.command("get").description("查询指定群聊的 lane 策略")).action(
    withOutput((opts: LaneOptions, _command: Command) => runGet(opts)),
  );
  options(lane.command("set").description("设置指定群聊的 lane 策略"))
    .addOption(new Option("--policy <policy>", "会话策略").choices(["shared", "per-person"]))
    .addOption(
      new Option("--directory-policy <policy>", "目录策略").choices(["isolated", "shared"]),
    )
    .action(withOutput((opts: LaneOptions, _command: Command) => runSet(opts)));
  return lane;
}
