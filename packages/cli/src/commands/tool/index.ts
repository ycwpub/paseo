import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { Command } from "commander";
import { BUILTIN_CLI_TOOLS } from "@getpaseo/protocol/tools/cli-tool-catalog";
import { readCliToolCatalog } from "@getpaseo/server/extensions";
import {
  readRemoteCliToolCatalog,
  runCustomScriptToolCommand,
} from "./custom-script-tool-command.js";
import { withOutput, type CommandOptions, type OutputSchema } from "../../output/index.js";
import { registerUsageTool } from "./usage.js";

type CliToolCatalog = Omit<Awaited<ReturnType<typeof readCliToolCatalog>>, "customTools">;

interface ToolOptions extends CommandOptions {
  home?: string;
  host?: string;
}

const catalogSchema: OutputSchema<CliToolCatalog> = {
  idField: "configPath",
  columns: [
    { header: "配置路径", field: "configPath" },
    { header: "配置错误", field: "configError" },
  ],
  renderHuman: (result) => {
    const catalogs = result.type === "single" ? [result.data] : result.data;
    return catalogs
      .map((catalog) => {
        const lines = [`配置：${catalog.configPath}`];
        if (catalog.configError) lines.push(catalog.configError);
        for (const entry of catalog.tools) {
          const source = entry.source === "builtin" ? "内置" : "自定义";
          lines.push(
            "",
            `${entry.name} (${entry.id}, ${source})`,
            entry.description,
            `命令：${entry.command}`,
            `用法：${entry.usage}`,
            `依赖：${entry.requirements.join(", ") || "无"}`,
          );
        }
        return lines.join("\n");
      })
      .join("\n");
  },
};

function toolHome(command: Command): string {
  return (
    command.optsWithGlobals<ToolOptions>().home ??
    process.env.PASEO_HOME ??
    join(homedir(), ".paseo")
  );
}

interface PullMasterOptions {
  remote: string;
  json?: boolean;
  format?: string;
}

export function createToolCommand(): Command {
  const tool = new Command("tool")
    .description("查看和运行 Paseo 内置及自定义工具")
    .option("--home <path>", "本地主机 Paseo home（默认 PASEO_HOME 或 ~/.paseo）")
    .option("--host <host>", "所选 Host 的脚本工具（放在工具名之前）");
  registerUsageTool(tool);
  tool
    .command("ls")
    .alias("list")
    .description("查看本地主机的 CLI 工具目录")
    .option("--json", "输出 JSON 目录")
    .action(
      withOutput(async (_options: ToolOptions, command: Command) => {
        const options = command.optsWithGlobals<ToolOptions>();
        let catalog: CliToolCatalog;
        if (options.host) {
          catalog = await readRemoteCliToolCatalog(options);
        } else {
          const { customTools: _customTools, ...local } = await readCliToolCatalog(
            toolHome(command),
          );
          catalog = local;
        }
        return { type: "single", data: catalog, schema: catalogSchema };
      }),
    );
  const pullMaster = BUILTIN_CLI_TOOLS.find((entry) => entry.id === "pull-master");
  if (!pullMaster) throw new Error("内置工具目录缺少 pull-master");
  const pullMasterCommand = tool.command(pullMaster.id).description(pullMaster.description);
  for (const argument of pullMaster.arguments) {
    pullMasterCommand.argument(argument.flags, argument.description);
  }
  for (const option of pullMaster.options) {
    const defaultValue = "defaultValue" in option ? option.defaultValue : undefined;
    pullMasterCommand.option(option.flags, option.description, defaultValue);
  }
  pullMasterCommand.action(
    async (directory: string, _options: PullMasterOptions, command: Command) => {
      const options = command.optsWithGlobals<PullMasterOptions>();
      const json = Boolean(options.json) || options.format === "json";
      const args = [
        "-u",
        "-c",
        await readFile(new URL("./pull_master.py", import.meta.url), "utf8"),
        directory,
        "--remote",
        options.remote,
      ];
      if (json) args.push("--json");

      process.exitCode = await new Promise<number>((resolve) => {
        const child = spawn("python3", args, { stdio: "inherit" });
        child.once("error", (error) => {
          const message = `无法启动内置工具，请检查 Python 3 是否已安装：${error.message}`;
          if (json) process.stdout.write(`${JSON.stringify({ error: message })}\n`);
          else process.stderr.write(`${message}\n`);
          resolve(2);
        });
        child.once("close", (code) => resolve(code ?? 1));
      });
    },
  );
  tool
    .command("*", { hidden: true })
    .allowUnknownOption()
    .allowExcessArguments()
    .action(async (_options: ToolOptions, command: Command) => {
      // Commander wildcard args include the unknown command name.
      const [id, ...forwardedArgs] = command.args;
      const options = command.optsWithGlobals<ToolOptions>();
      if (options.host) {
        await runCustomScriptToolCommand(id, forwardedArgs, options);
        return;
      }
      const catalog = await readCliToolCatalog(toolHome(command));
      if (catalog.configError) {
        process.stderr.write(`${catalog.configPath}\n${catalog.configError}\n`);
        process.exitCode = 2;
        return;
      }
      const customTool = catalog.customTools.find((entry) => entry.id === id);
      if (!customTool) {
        process.stderr.write(`未知工具 ${id}；运行 paseo tool ls 查看可用工具。\n`);
        process.exitCode = 2;
        return;
      }
      if (customTool.type) {
        await runCustomScriptToolCommand(id, forwardedArgs, options, customTool);
        return;
      }
      process.exitCode = await new Promise<number>((resolve) => {
        let child;
        try {
          child = spawn(customTool.command[0], [...customTool.command.slice(1), ...forwardedArgs], {
            stdio: "inherit",
          });
        } catch (error) {
          process.stderr.write(`无法启动自定义工具 ${id}：${String(error)}\n`);
          resolve(2);
          return;
        }
        child.once("error", (error) => {
          process.stderr.write(`无法启动自定义工具 ${id}：${error.message}\n`);
          resolve(2);
        });
        child.once("close", (code) => resolve(code ?? 1));
      });
    });
  return tool;
}
