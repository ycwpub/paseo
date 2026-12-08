import { homedir } from "node:os";
import path from "node:path";
import { Command } from "commander";
import {
  runLocalExecutionProfileGet,
  runLocalExecutionProfileSet,
  type ExecutionProfileCommandResult,
} from "@getpaseo/server/extensions";
import {
  withOutput,
  type CommandOptions,
  type OutputSchema,
  type SingleResult,
} from "../output/index.js";
import { addJsonOption } from "../utils/command-options.js";

interface ExecutionProfileOptions extends CommandOptions {
  home?: string;
  zeroInjection?: boolean;
}

const schema: OutputSchema<ExecutionProfileCommandResult> = {
  // 无稳定业务 ID，用固定占位符避免崩溃。
  idField: () => "execution-profile",
  columns: [
    {
      header: "零额外注入",
      field: (result) => result.config.zeroInjection,
    },
  ],
  renderHuman: (result) => JSON.stringify(result, null, 2),
};

/** 推导 paseo home：显式 --home > PASEO_HOME > ~/.paseo（镜像 lark/history.ts）。 */
function resolvePaseoHome(options: ExecutionProfileOptions): string {
  return path.resolve(options.home ?? process.env.PASEO_HOME ?? path.join(homedir(), ".paseo"));
}

export async function runExecutionProfileGet(
  options: ExecutionProfileOptions,
): Promise<SingleResult<ExecutionProfileCommandResult>> {
  const paseoHome = resolvePaseoHome(options);
  try {
    return {
      type: "single" as const,
      data: runLocalExecutionProfileGet(paseoHome),
      schema,
    };
  } catch (error) {
    // 纯读命令，无敏感上下文，可透传中文信息。
    throw {
      code: "EXECUTION_PROFILE_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

export async function runExecutionProfileSet(
  options: ExecutionProfileOptions,
): Promise<SingleResult<ExecutionProfileCommandResult>> {
  const paseoHome = resolvePaseoHome(options);
  try {
    return {
      type: "single" as const,
      data: runLocalExecutionProfileSet(paseoHome, {
        zeroInjection: Boolean(options.zeroInjection),
      }),
      schema,
    };
  } catch (error) {
    throw {
      code: "EXECUTION_PROFILE_FAILED",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** `execution-profile get/set` 命令；配置读写为纯文件操作，无需 daemon。 */
export function createExecutionProfileCommand(): Command {
  const command = new Command("execution-profile").description("执行 profile 配置保存/恢复（B18）");

  addJsonOption(
    command
      .command("get")
      .description("读取当前执行 profile 配置")
      .option("--home <path>", "Paseo home directory (default: ~/.paseo)"),
  ).action(
    withOutput((opts: ExecutionProfileOptions, _cmd: Command) => runExecutionProfileGet(opts)),
  );

  addJsonOption(
    command
      .command("set")
      .description("保存执行 profile 配置")
      .option("--home <path>", "Paseo home directory (default: ~/.paseo)")
      .option("--zero-injection", "开启零额外注入（不加则为 false）"),
  ).action(
    withOutput((opts: ExecutionProfileOptions, _cmd: Command) => runExecutionProfileSet(opts)),
  );

  return command;
}
