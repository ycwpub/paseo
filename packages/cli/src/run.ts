import { renderErrorAsync, toCommandError, defaultOutputOptions } from "./output/render-async.js";
import { createCliForArgv, KNOWN_CLI_COMMANDS } from "./cli.js";
import { classifyInvocation } from "./classify.js";
import { BUILTIN_CLI_TOOLS } from "@getpaseo/protocol/tools/cli-tool-catalog";

export interface RunCliOptions {
  cwd?: string;
  nodeArgv?: [string, string];
}

export function createCliParseArgv(input: {
  argv: string[];
  cwd: string;
  nodeArgv?: [string, string];
}): string[] | { kind: "open-project"; resolvedPath: string } {
  const invocation = classifyInvocation({
    argv: input.argv,
    knownCommands: KNOWN_CLI_COMMANDS,
    cwd: input.cwd,
  });

  if (invocation.kind === "open-project") {
    return invocation;
  }

  const nodeArgv = input.nodeArgv ?? ["paseo", "paseo"];
  const isOnboardRootFlag = invocation.argv[0] === "--relay" || invocation.argv[0] === "--no-relay";
  let cliArgv = invocation.argv;
  if (invocation.argv.length === 0) {
    cliArgv = ["onboard"];
  } else if (isOnboardRootFlag) {
    cliArgv = ["onboard", ...invocation.argv];
  }
  return [...nodeArgv, ...protectCustomToolArguments(cliArgv)];
}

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

// The program that started the CLI can close its end of stdout before the output
// is written, as `paseo ls | head -1` or a launcher that discards output does.
// Drop the output nobody reads and let the command finish, instead of surfacing
// the failed write as an uncaught error.
function ignoreClosedStdout(error: NodeJS.ErrnoException): void {
  if (error.code !== "EPIPE") {
    throw error;
  }
}

export async function runCli(argv: string[], options: RunCliOptions = {}): Promise<number> {
  if (!process.stdout.listeners("error").includes(ignoreClosedStdout)) {
    process.stdout.on("error", ignoreClosedStdout);
  }

  const parseArgv = createCliParseArgv({
    argv,
    cwd: options.cwd ?? process.cwd(),
    nodeArgv: options.nodeArgv,
  });

  if (!Array.isArray(parseArgv)) {
    const { openDesktopWithProject } = await import("./commands/open.js");
    await openDesktopWithProject(parseArgv.resolvedPath);
    return typeof process.exitCode === "number" ? process.exitCode : 0;
  }

  const program = await createCliForArgv(parseArgv.slice(2));
  try {
    await program.parseAsync(parseArgv, { from: "node" });
  } catch (error) {
    process.stderr.write(
      (await renderErrorAsync(toCommandError(error), {
        ...defaultOutputOptions,
        format: argv.includes("--json") ? "json" : "table",
      })) + "\n",
    );
    return 1;
  }
  return typeof process.exitCode === "number" ? process.exitCode : 0;
}
