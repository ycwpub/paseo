import { readFile } from "node:fs/promises";
import { Command } from "commander";
import { connectToDaemon } from "../utils/client.js";
import { addJsonAndDaemonHostOptions } from "../utils/command-options.js";
import { withOutput, type CommandOptions } from "../output/index.js";

export async function parseWorkbenchInput(raw: string, file?: string): Promise<unknown> {
  if (file && raw !== "{}") throw new Error("--input 与 --input-file 只能选择一个。");
  const text = file ? await readFile(file, "utf8") : raw;
  if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw new Error("工作台输入超过 8 MiB。");
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("工作台输入必须是有效 JSON。");
  }
}

export function createWorkbenchCommand(): Command {
  return addJsonAndDaemonHostOptions(
    new Command("workbench").description(
      "调用协作工作台 RPC（主会话、任务、看板、Router、通知、恢复、创作与运行工具）",
    ),
  )
    .argument("<method>", "RPC 名称，例如 boards.state 或 runtime.state")
    .option("--input <json>", "JSON 输入", "{}")
    .option("--input-file <path>", "读取 JSON 文件")
    .action(
      withOutput<{ method: string; output: unknown }, [string]>(
        async (method: string, options: CommandOptions) => {
          if (
            !/^(companion|boards|router|notifications|recovery|creative|channels|runtime)\.[a-z0-9._-]+$/.test(
              method,
            )
          )
            throw new Error("工作台 RPC 名称无效。");
          const input = await parseWorkbenchInput(
            String(options.input),
            typeof options.inputFile === "string" ? options.inputFile : undefined,
          );
          const client = await connectToDaemon({ target: options.daemonTarget });
          try {
            const output = await client.invokePluginRpc("agent-dock-workbench", method, input);
            return {
              type: "single" as const,
              data: { method, output },
              schema: {
                idField: "method" as const,
                columns: [],
                renderHuman: () => JSON.stringify(output, null, 2),
              },
            };
          } finally {
            await client.close();
          }
        },
      ),
    );
}
