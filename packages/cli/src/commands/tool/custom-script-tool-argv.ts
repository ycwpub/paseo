import { Command, type ParseOptions } from "commander";
import { BUILTIN_CLI_TOOLS } from "@getpaseo/protocol/tools/cli-tool-catalog";

// Stop Commander parsing at a custom tool name. Its schema owns all later flags.
function protectCustomToolArguments(argv: string[]): string[] {
  const valueOptions = new Set(["-o", "--format", "--host", "--home"]);
  let toolCommand = false;
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index]!;
    if (token === "--" || token === "help") return argv;
    if (valueOptions.has(token)) {
      index++;
      continue;
    }
    if (token.startsWith("-")) continue;
    if (!toolCommand) {
      if (token !== "tool") return argv;
      toolCommand = true;
      continue;
    }
    if (["ls", "list", ...BUILTIN_CLI_TOOLS.map((entry) => entry.id)].includes(token)) return argv;
    if (argv[index + 1] === "--") return argv;
    return [...argv.slice(0, index + 1), "--", ...argv.slice(index + 1)];
  }
  return argv;
}

export class ScriptToolAwareCommand extends Command {
  override parseAsync(argv = process.argv, options?: ParseOptions): Promise<this> {
    const from =
      options?.from ??
      (process.versions.electron &&
      !(process as NodeJS.Process & { defaultApp?: boolean }).defaultApp
        ? "electron"
        : "node");
    let prefixLength = 2;
    if (from === "user") prefixLength = 0;
    else if (from === "electron") prefixLength = 1;
    return super.parseAsync(
      [...argv.slice(0, prefixLength), ...protectCustomToolArguments(argv.slice(prefixLength))],
      options,
    );
  }
}
