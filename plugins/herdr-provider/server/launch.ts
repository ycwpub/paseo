import { z } from "zod";
import type { ProviderSessionConfig } from "@getpaseo/plugin/server/provider";
import { HerdrError } from "./socket.js";

export const HERDR_NATIVE_KINDS = [
  "pi",
  "claude",
  "codex",
  "gemini",
  "cursor",
  "devin",
  "agy",
  "cline",
  "omp",
  "mastracode",
  "opencode",
  "copilot",
  "kimi",
  "kiro",
  "droid",
  "amp",
  "grok",
  "hermes",
  "kilo",
  "qodercli",
  "qwen",
  "letta",
  "maki",
  "muse",
] as const;
export const HERDR_KINDS = [...HERDR_NATIVE_KINDS, "traecli"] as const;
const exactName = z.string().regex(/^[A-Za-z0-9-]+(?:_[A-Za-z0-9-]+)*$/);

export function buildLaunch(config: ProviderSessionConfig) {
  if (config.wrap) throw new HerdrError("unsupported", "Herdr does not support launch wraps");
  if (Object.keys(config.providerOptions ?? config.settings).length)
    throw new HerdrError("unsupported", "Herdr does not support provider options");
  const kind = z.enum(HERDR_KINDS).parse(config.mode ?? "codex");
  if ((config.model || config.thinkingOption) && kind !== "codex" && kind !== "claude")
    throw new HerdrError(
      "unsupported",
      "Herdr model/thinking overrides currently support codex and claude only",
    );
  const args = config.model ? ["--model", config.model] : [];
  if (config.thinkingOption) {
    if (kind === "codex")
      args.push("-c", `model_reasoning_effort=${JSON.stringify(config.thinkingOption)}`);
    else args.push("--effort", config.thinkingOption);
  }
  const servers = Object.entries(config.mcpServers);
  if ((servers.length || config.toolPolicy) && kind !== "claude")
    throw new HerdrError(
      "unsupported",
      "Structured MCP/tool policies currently support Claude only",
    );
  args.push(...mcpArgs(config));
  shellCommand(kind, args);
  return { kind, args, command: kind === "cursor" ? "cursor-agent" : kind };
}

function mcpArgs(config: ProviderSessionConfig): string[] {
  const servers = Object.entries(config.mcpServers);
  const args: string[] = [];
  if (servers.length || config.toolPolicy) {
    const mcpServers = Object.fromEntries(
      servers.map(([name, server]) => {
        exactName.parse(name);
        if (server.alwaysLoad !== undefined)
          throw new HerdrError("unsupported", "Claude cannot enforce MCP alwaysLoad");
        if (server.type === "stdio")
          return [
            name,
            {
              type: server.type,
              command: server.command,
              args: server.args ?? [],
              env: server.env ?? {},
            },
          ];
        const url = new URL(server.url);
        if (!["http:", "https:"].includes(url.protocol))
          throw new HerdrError("unsupported", "MCP URL must use HTTP(S)");
        return [name, { type: server.type, url: server.url, headers: server.headers ?? {} }];
      }),
    );
    args.push("--mcp-config", JSON.stringify({ mcpServers }), "--strict-mcp-config");
    const tools =
      config.toolPolicy?.preapproved.map(({ server, tool }) => {
        exactName.parse(server);
        exactName.parse(tool);
        if (!Object.hasOwn(config.mcpServers, server))
          throw new HerdrError(
            "unsupported",
            "Preapproved MCP tool must reference a configured server",
          );
        return `mcp__${server}__${tool}`;
      }) ?? [];
    if (tools.length) args.push("--allowedTools", ...new Set(tools));
  }
  return args;
}

export function shellCommand(command: string, args: readonly string[]): string {
  return [command, ...args]
    .map((value) => {
      if (value.includes(String.fromCharCode(0)))
        throw new HerdrError("unsupported", "CLI argument contains NUL");
      return `'${value.replace(/'/g, `'\\''`)}'`;
    })
    .join(" ");
}

export function unsupportedKind(error: unknown): boolean {
  if (!error || typeof error !== "object" || !("code" in error) || !("message" in error))
    return false;
  return (
    error.code === "unsupported_agent" ||
    (error.code === "invalid_params" &&
      typeof error.message === "string" &&
      /unknown variant|unsupported.*kind|invalid.*kind/i.test(error.message))
  );
}
