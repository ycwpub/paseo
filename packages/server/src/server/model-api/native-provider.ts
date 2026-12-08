import type { ProviderRuntimeSettings } from "../agent/provider-launch-config.js";
import type { CommandRunnerProviderSpec } from "../agent/providers/command-runner/command-runner-specs.js";

// 命令前缀可保留网关包装器和性能参数，但不能改变独立推理的工具、配置或会话边界。
const ISOLATION_FLAGS = new Set([
  "--tools",
  "--allowedTools",
  "--allowed-tools",
  "--disallowedTools",
  "--disallowed-tools",
  "--mcp-config",
  "--strict-mcp-config",
  "--settings",
  "--setting-sources",
  "--plugin-dir",
  "--plugin-url",
  "--agent",
  "--agents",
  "--resume",
  "-r",
  "--continue",
  "-c",
  "--session-id",
  "--system-prompt",
  "--append-system-prompt",
  "--system-prompt-file",
  "--append-system-prompt-file",
  "--output-format",
  "--input-format",
  "--json-schema",
  "--print",
  "-p",
  "--chrome",
  "--brief",
  "--ide",
  "--remote-control",
  "--bg",
  "--background",
  "--bare",
  "--",
  "--model",
]);

function reduceClaudeResult(output: string): string {
  const result: unknown = JSON.parse(output);
  if (
    !result ||
    typeof result !== "object" ||
    !("type" in result) ||
    result.type !== "result" ||
    !("is_error" in result) ||
    result.is_error !== false ||
    !("result" in result) ||
    typeof result.result !== "string" ||
    !result.result.trim()
  ) {
    throw new Error("Claude native inference failed: invalid or error result");
  }
  return result.result;
}

const CLAUDE_NATIVE_SPEC: CommandRunnerProviderSpec = {
  id: "claude",
  executable: "claude",
  modelFlag: "--model",
  buildArgs: ({ model } = {}) => [
    "--print",
    "--tools",
    "",
    "--strict-mcp-config",
    "--mcp-config",
    '{"mcpServers":{}}',
    "--setting-sources",
    "",
    "--safe-mode",
    "--disable-slash-commands",
    "--no-chrome",
    "--no-session-persistence",
    "--system-prompt",
    "",
    "--output-format",
    "json",
    ...(model ? ["--model", model] : []),
  ],
  parseOutput: () => [],
  reduceFinal: reduceClaudeResult,
};

/** 仅声明已实现的独立零工具能力，不把 command-runner 或 binary 存在当作支持证明。 */
export function getNativeInferProviderSpec(
  provider: string,
  settings?: ProviderRuntimeSettings,
): CommandRunnerProviderSpec | undefined {
  if (provider !== "claude") return undefined;
  const command = settings?.command;
  let args: string[] = [];
  if (command?.mode === "replace") args = command.argv.slice(1);
  if (command?.mode === "append") args = command.args ?? [];
  if (args.some((arg) => ISOLATION_FLAGS.has(arg.split("=")[0]))) return undefined;
  return CLAUDE_NATIVE_SPEC;
}
