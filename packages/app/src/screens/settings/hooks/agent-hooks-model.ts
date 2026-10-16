import type {
  AgentHookEvent,
  ConfiguredAgentHook,
  ConfiguredAgentHooks,
} from "@getpaseo/protocol/messages";

export interface AgentHookDraft {
  rowId: string;
  id: string;
  event: AgentHookEvent;
  enabled: boolean;
  command: string;
  argsText: string;
  envText: string;
  timeoutMsText: string;
  failureMode: "continue" | "block";
}

export interface AgentHooksDraft {
  enabled: boolean;
  hooks: AgentHookDraft[];
}

function envToText(env: Record<string, string> | undefined): string {
  return Object.entries(env ?? {})
    .map(([key, value]) => `${key}=${value}`)
    .join("\n");
}

function parseEnv(text: string): Record<string, string> {
  return Object.fromEntries(
    text
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const separator = line.indexOf("=");
        return [line.slice(0, separator).trim(), line.slice(separator + 1)] as const;
      }),
  );
}

export function createAgentHookDraft(rowId: string): AgentHookDraft {
  const suffix = rowId.startsWith("row-") ? rowId.slice("row-".length) : rowId;
  return {
    rowId,
    id: `hook-${suffix}`,
    event: "SessionStart",
    enabled: true,
    command: "",
    argsText: "",
    envText: "",
    timeoutMsText: "10000",
    failureMode: "continue",
  };
}

export function agentHooksConfigToDraft(
  config: ConfiguredAgentHooks | null | undefined,
): AgentHooksDraft {
  return {
    enabled: config?.enabled === true,
    hooks: (config?.hooks ?? []).map((hook, index) => ({
      rowId: `agent-hook-${index + 1}`,
      id: hook.id,
      event: hook.event,
      enabled: hook.enabled !== false,
      command: hook.command,
      argsText: hook.args?.join("\n") ?? "",
      envText: envToText(hook.env),
      timeoutMsText: String(hook.timeoutMs ?? 10_000),
      failureMode: hook.failureMode ?? "continue",
    })),
  };
}

export function validateAgentHooksDraft(draft: AgentHooksDraft): string[] {
  const errors: string[] = [];
  const ids = new Set<string>();
  draft.hooks.forEach((hook, index) => {
    const label = `第 ${index + 1} 条 Hook`;
    const id = hook.id.trim();
    if (!id) errors.push(`${label} 缺少 ID`);
    else if (ids.has(id)) errors.push(`${label} 的 ID 与其他 Hook 重复`);
    else ids.add(id);
    if (!hook.command.trim()) errors.push(`${label} 缺少命令`);
    const timeoutMs = Number(hook.timeoutMsText);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 120_000) {
      errors.push(`${label} 超时必须为 100～120000 毫秒`);
    }
    hook.envText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .forEach((line, lineIndex) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*=.*$/u.test(line)) {
          errors.push(`${label} 环境变量第 ${lineIndex + 1} 行必须为 KEY=VALUE`);
        }
      });
  });
  return errors;
}

function draftHookToConfig(hook: AgentHookDraft): ConfiguredAgentHook {
  const args = hook.argsText
    .split("\n")
    .map((argument) => argument.trim())
    .filter(Boolean);
  const env = parseEnv(hook.envText);
  return {
    id: hook.id.trim(),
    event: hook.event,
    enabled: hook.enabled,
    command: hook.command.trim(),
    ...(args.length > 0 ? { args } : {}),
    ...(Object.keys(env).length > 0 ? { env } : {}),
    timeoutMs: Number(hook.timeoutMsText),
    failureMode: hook.failureMode,
  };
}

export function agentHooksDraftToConfig(draft: AgentHooksDraft): ConfiguredAgentHooks {
  return {
    enabled: draft.enabled,
    hooks: draft.hooks.map(draftHookToConfig),
  };
}
