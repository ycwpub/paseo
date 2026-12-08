import { parseScriptToolArgs, runScriptTool } from "@getpaseo/server/extensions";
import type {
  ScriptCliToolDefinition,
  ScriptCliToolResult,
} from "@getpaseo/protocol/tools/custom-script-tools";
import { connectToDaemon } from "../../utils/client.js";
import { selectDaemonTarget } from "../../utils/daemon-target.js";

interface ToolSelection {
  home?: string;
  host?: string;
}

function printScriptHelp(tool: ScriptCliToolDefinition): void {
  const required = tool.inputSchema.required;
  const properties = tool.inputSchema.properties as Record<string, unknown>;
  const flags = Object.entries(properties).map(([name, value]) => {
    const schema = value as Record<string, unknown> | null;
    const optional = Array.isArray(required) && required.includes(name) ? "必填" : "可选";
    return `  --${name} (${String(schema?.type ?? "JSON")}, ${optional}) ${String(schema?.description ?? "")}`;
  });
  process.stdout.write(
    `${tool.description}\n用法：paseo tool ${tool.id} [参数]\n${flags.join("\n")}\n`,
  );
}

function printScriptResult(result: ScriptCliToolResult): void {
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.error) process.stderr.write(`${result.error}\n`);
  if (!result.error && result.stdout)
    process.stdout.write(result.stdout.endsWith("\n") ? result.stdout : `${result.stdout}\n`);
  process.exitCode = result.exitCode;
}

export async function readRemoteCliToolCatalog(options: ToolSelection) {
  const client = await connectToDaemon({ target: selectDaemonTarget(options) });
  try {
    const { requestId: _requestId, error, ...catalog } = await client.listCliTools();
    if (error) throw new Error(error);
    return catalog;
  } finally {
    await client.close();
  }
}

async function runLocalScriptTool(tool: ScriptCliToolDefinition, input: Record<string, unknown>) {
  const controller = new AbortController();
  let interruptedExitCode: number | undefined;
  const interrupt = () => {
    interruptedExitCode = 130;
    controller.abort();
  };
  const terminate = () => {
    interruptedExitCode = 143;
    controller.abort();
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", terminate);
  try {
    const result = await runScriptTool(tool, input, {
      cwd: process.cwd(),
      signal: controller.signal,
    });
    return interruptedExitCode === undefined
      ? result
      : { ...result, exitCode: interruptedExitCode };
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", terminate);
  }
}

export async function runCustomScriptToolCommand(
  id: string,
  argv: string[],
  options: ToolSelection,
  localTool?: ScriptCliToolDefinition,
): Promise<void> {
  let client;
  try {
    let tool = localTool;
    if (options.host) {
      client = await connectToDaemon({ target: selectDaemonTarget(options) });
      if (client.getLastServerInfoMessage()?.features?.customScriptTools !== true)
        throw new Error("所选 Host 不支持自定义脚本工具，请升级该 Host。");
      const inspected = await client.inspectCliTool(id);
      if (inspected.error || !inspected.tool)
        throw new Error(inspected.error ?? `未知脚本工具：${id}`);
      tool = inspected.tool;
    }
    if (!tool) throw new Error(`未知脚本工具：${id}`);
    if (argv.length === 1 && ["--help", "-h"].includes(argv[0]!)) {
      printScriptHelp(tool);
      return;
    }
    const input = parseScriptToolArgs(tool, argv);
    printScriptResult(
      client ? await client.runCliTool(id, input) : await runLocalScriptTool(tool, input),
    );
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 2;
  } finally {
    await client?.close();
  }
}
