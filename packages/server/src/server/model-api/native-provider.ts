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

const CODEX_DISABLED_FEATURES = [
  "shell_tool",
  "unified_exec",
  "apps",
  "plugins",
  "hooks",
  "multi_agent",
  "multi_agent_v2",
  "view_image",
  "image_generation",
  "browser_use",
  "browser_use_external",
  "computer_use",
  "code_mode",
  "code_mode_host",
  "memories",
  "skill_search",
  "sleep_tool",
  "goals",
  "shell_snapshot",
];

function reduceCodexResult(output: string): string {
  let completed = false;
  const messages: string[] = [];
  for (const line of output.split("\n").filter((row) => row.trim())) {
    const event = JSON.parse(line);
    if (event.type === "turn.failed" || event.type === "error")
      throw new Error("Codex native inference failed");
    if (event.type === "turn.completed") completed = true;
    if (
      event.type === "item.completed" &&
      event.item?.type === "agent_message" &&
      typeof event.item.text === "string"
    )
      messages.push(event.item.text);
  }
  if (!completed || !messages.join("\n").trim())
    throw new Error("Codex native inference failed: missing completed answer");
  return messages.join("\n");
}

const CODEX_NATIVE_SPEC: CommandRunnerProviderSpec = {
  id: "codex",
  executable: "codex",
  modelFlag: "--model",
  buildArgs: ({ model } = {}) => [
    "exec",
    "--ephemeral",
    "--skip-git-repo-check",
    "--ignore-rules",
    "--sandbox",
    "read-only",
    "--json",
    "-c",
    "mcp_servers={}",
    "-c",
    'web_search="disabled"',
    "-c",
    "tools.update_plan.enabled=false",
    "-c",
    "tools.experimental_request_user_input.enabled=false",
    ...CODEX_DISABLED_FEATURES.flatMap((feature) => ["-c", `features.${feature}=false`]),
    ...(model ? ["--model", model] : []),
  ],
  parseOutput: () => [],
  reduceFinal: reduceCodexResult,
};

const CODEX_ISOLATION_FLAGS = new Set([
  ...ISOLATION_FLAGS,
  "--config",
  "--enable",
  "--disable",
  "--profile",
  "--sandbox",
  "-s",
  "-m",
  "--cd",
  "-C",
  "--add-dir",
  "--worktree",
  "--dangerously-bypass-approvals-and-sandbox",
  "--dangerously-bypass-hook-trust",
  "--trust",
  "--oss",
  "--local-provider",
  "--output-last-message",
  "-o",
  "--output-schema",
]);
const NATIVE_SPECS = new Map([
  ["claude", CLAUDE_NATIVE_SPEC],
  ["aiden-claude", CLAUDE_NATIVE_SPEC],
  ["codex", CODEX_NATIVE_SPEC],
  ["aiden-codex", CODEX_NATIVE_SPEC],
]);

/** 仅声明已实现的独立零工具能力，不把 command-runner 或 binary 存在当作支持证明。 */
export function getNativeInferProviderSpec(
  provider: string,
  settings?: ProviderRuntimeSettings,
): CommandRunnerProviderSpec | undefined {
  const spec = NATIVE_SPECS.get(provider);
  if (!spec) return undefined;
  const command = settings?.command;
  let args: string[] = [];
  if (command?.mode === "replace") args = command.argv.slice(1);
  if (command?.mode === "append") args = command.args ?? [];
  const forbidden = spec.id === "codex" ? CODEX_ISOLATION_FLAGS : ISOLATION_FLAGS;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    const flag = arg.split("=")[0];
    if (spec.id === "codex" && (flag === "-c" || flag === "--config")) {
      const value = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++index];
      // Retain Host gateway identity, but no tools, hooks, profiles or notifier commands.
      if (!value || !/^(?:model_provider\s*=\s*["'][\w.-]+["']|notify\s*=\s*\[\s*\])$/u.test(value))
        return undefined;
      continue;
    }
    if (forbidden.has(flag)) return undefined;
  }
  return spec;
}
