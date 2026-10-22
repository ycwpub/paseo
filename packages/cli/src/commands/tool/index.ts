import { spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { Command } from "commander";

interface PullMasterOptions {
  remote: string;
  json?: boolean;
  format?: string;
}

export function createToolCommand(): Command {
  const tool = new Command("tool").description("运行 Paseo 内置工具");
  tool
    .command("pull-master")
    .description("递归查找 Git 仓库，切换到 master 并仅快进拉取")
    .argument("<directory>", "当前主机上的扫描目录")
    .option("--remote <name>", "Git remote 名称", "origin")
    .option("--json", "输出 JSON 结果")
    .action(async (directory: string, _options: PullMasterOptions, command: Command) => {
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
    });
  return tool;
}
