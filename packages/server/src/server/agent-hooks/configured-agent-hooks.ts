import { spawn } from "node:child_process";
import {
  AGENT_HOOK_EVENTS,
  AgentHookEventSchema,
  BLOCKABLE_AGENT_HOOK_EVENTS,
  ConfiguredAgentHooksSchema,
  type AgentHookEvent,
  type ConfiguredAgentHook,
  type ConfiguredAgentHooks,
} from "@getpaseo/protocol/messages";
import { loadPersistedConfig } from "../persisted-config.js";

export const CONFIGURED_AGENT_HOOK_CONTEXT_ENV = "PASEO_CONFIGURED_AGENT_HOOKS_CONTEXT";
export const CONFIGURED_AGENT_HOOK_EVENT_PREFIX = "ConfiguredAgentHook:";
const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_INPUT_BYTES = 256 * 1024;
const MAX_OUTPUT_BYTES = 64 * 1024;

export interface ConfiguredAgentHookContext {
  version: 1;
  provider: string;
  agentId: string;
  cwd: string;
  hooks: ConfiguredAgentHook[];
}

interface SerializedConfiguredAgentHookContext {
  version: 1;
  paseoHome: string;
  provider: string;
  agentId: string;
  cwd: string;
}

export interface ConfiguredAgentHookFailure {
  hookId: string;
  message: string;
}

export interface ConfiguredAgentHookResult {
  allowed: boolean;
  failures: ConfiguredAgentHookFailure[];
}

export interface ConfiguredAgentHookExecution {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  timeoutMs: number;
}

export type ConfiguredAgentHookExecutor = (
  execution: ConfiguredAgentHookExecution,
) => Promise<{ exitCode: number | null; stderr: string }>;

export interface ConfiguredAgentHooksLaunchContext {
  env: Record<string, string>;
  nativeEvents: readonly AgentHookEvent[];
  commandForEvent(event: AgentHookEvent): string;
  commandWindowsForEvent(event: AgentHookEvent): string;
  timeoutSecForEvent(event: AgentHookEvent): number;
  run(event: AgentHookEvent, nativeInput: unknown): Promise<ConfiguredAgentHookResult>;
}

function serializeContext(context: SerializedConfiguredAgentHookContext): string {
  return Buffer.from(JSON.stringify(context), "utf8").toString("base64url");
}

function parseContext(value: string): SerializedConfiguredAgentHookContext {
  try {
    const raw = JSON.parse(Buffer.from(value, "base64url").toString("utf8")) as Record<
      string,
      unknown
    >;
    if (
      raw.version !== 1 ||
      typeof raw.paseoHome !== "string" ||
      typeof raw.provider !== "string" ||
      typeof raw.agentId !== "string" ||
      typeof raw.cwd !== "string"
    ) {
      throw new Error("invalid fields");
    }
    return {
      version: 1,
      paseoHome: raw.paseoHome,
      provider: raw.provider,
      agentId: raw.agentId,
      cwd: raw.cwd,
    };
  } catch {
    throw new Error("Invalid configured Agent Hook context");
  }
}

function isBlockableEvent(event: AgentHookEvent): boolean {
  return (BLOCKABLE_AGENT_HOOK_EVENTS as readonly AgentHookEvent[]).includes(event);
}

function shellToken(value: string): string {
  return /^[A-Za-z0-9_./:-]+$/u.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`;
}

function windowsToken(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

function hookFailureMessage(
  hook: ConfiguredAgentHook,
  result: { exitCode: number | null; stderr: string },
) {
  const detail = result.stderr.trim();
  return detail
    ? `Hook ${hook.id} 失败（退出码 ${result.exitCode ?? "unknown"}）：${detail}`
    : `Hook ${hook.id} 失败（退出码 ${result.exitCode ?? "unknown"}）`;
}

async function executeConfiguredHook(
  execution: ConfiguredAgentHookExecution,
): Promise<{ exitCode: number | null; stderr: string }> {
  return await new Promise((resolve) => {
    const child = spawn(execution.command, execution.args, {
      cwd: execution.cwd,
      env: execution.env,
      stdio: ["pipe", "ignore", "pipe"],
      windowsHide: true,
    });
    let stderr = "";
    let settled = false;
    const finish = (result: { exitCode: number | null; stderr: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      // oxlint-disable-next-line promise/no-multiple-resolved -- All process completion paths share this guarded settlement.
      resolve(result);
    };
    const timeout = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ exitCode: null, stderr: `timed out after ${execution.timeoutMs}ms` });
    }, execution.timeoutMs);
    child.stderr.on("data", (chunk: Buffer | string) => {
      if (Buffer.byteLength(stderr) >= MAX_OUTPUT_BYTES) return;
      stderr = `${stderr}${String(chunk)}`.slice(0, MAX_OUTPUT_BYTES);
    });
    child.stdin.on("error", () => undefined);
    child.once("error", (error) => finish({ exitCode: null, stderr: error.message }));
    child.once("exit", (exitCode) => finish({ exitCode, stderr }));
    child.stdin.end(execution.stdin);
  });
}

export async function runConfiguredAgentHooks(input: {
  context: ConfiguredAgentHookContext;
  event: AgentHookEvent;
  nativeInput: unknown;
  execute?: ConfiguredAgentHookExecutor;
}): Promise<ConfiguredAgentHookResult> {
  const hooks = input.context.hooks.filter(
    (hook) => hook.enabled !== false && hook.event === input.event,
  );
  const failures: ConfiguredAgentHookFailure[] = [];
  const serializedInput = JSON.stringify(input.nativeInput ?? null);
  const stdin =
    Buffer.byteLength(serializedInput) <= MAX_INPUT_BYTES
      ? serializedInput
      : JSON.stringify({
          hook_event_name: input.event,
          truncated: true,
          originalBytes: Buffer.byteLength(serializedInput),
        });
  for (const hook of hooks) {
    let result: { exitCode: number | null; stderr: string };
    try {
      result = await (input.execute ?? executeConfiguredHook)({
        command: hook.command,
        args: hook.args ?? [],
        cwd: input.context.cwd,
        env: {
          ...process.env,
          ...hook.env,
          PASEO_HOOK_EVENT: input.event,
          PASEO_AGENT_PROVIDER: input.context.provider,
          PASEO_AGENT_ID: input.context.agentId,
          PASEO_AGENT_CWD: input.context.cwd,
        } as Record<string, string>,
        stdin,
        timeoutMs: hook.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      });
    } catch (error) {
      result = {
        exitCode: null,
        stderr: error instanceof Error ? error.message : String(error),
      };
    }
    if (result.exitCode === 0) continue;
    failures.push({ hookId: hook.id, message: hookFailureMessage(hook, result) });
    if (hook.failureMode === "block" && isBlockableEvent(input.event)) {
      return { allowed: false, failures };
    }
  }
  return { allowed: true, failures };
}

export function createConfiguredAgentHooksLaunchContext(input: {
  config: ConfiguredAgentHooks | null | undefined;
  paseoHome: string;
  provider: string;
  agentId: string;
  cwd: string;
}): ConfiguredAgentHooksLaunchContext | null {
  if (input.config?.enabled !== true) return null;
  const hooks = input.config.hooks.filter((hook) => hook.enabled !== false);
  if (hooks.length === 0) return null;
  const context: ConfiguredAgentHookContext = {
    version: 1,
    provider: input.provider,
    agentId: input.agentId,
    cwd: input.cwd,
    hooks,
  };
  const serializedContext: SerializedConfiguredAgentHookContext = {
    version: 1,
    paseoHome: input.paseoHome,
    provider: input.provider,
    agentId: input.agentId,
    cwd: input.cwd,
  };
  return {
    env: { [CONFIGURED_AGENT_HOOK_CONTEXT_ENV]: serializeContext(serializedContext) },
    nativeEvents: AGENT_HOOK_EVENTS.filter((event) => hooks.some((hook) => hook.event === event)),
    commandForEvent: (event) =>
      `[ -n "$${CONFIGURED_AGENT_HOOK_CONTEXT_ENV}" ] && "${"${PASEO_HOOK_CLI:-paseo}"}" hooks ${shellToken(
        input.provider,
      )} ${shellToken(`${CONFIGURED_AGENT_HOOK_EVENT_PREFIX}${event}`)}`,
    commandWindowsForEvent: (event) =>
      `if defined ${CONFIGURED_AGENT_HOOK_CONTEXT_ENV} (if defined PASEO_HOOK_CLI ("%PASEO_HOOK_CLI%" hooks ${windowsToken(
        input.provider,
      )} ${windowsToken(
        `${CONFIGURED_AGENT_HOOK_EVENT_PREFIX}${event}`,
      )}) else (paseo hooks ${windowsToken(input.provider)} ${windowsToken(
        `${CONFIGURED_AGENT_HOOK_EVENT_PREFIX}${event}`,
      )})) else (exit /b 0)`,
    timeoutSecForEvent: (event) =>
      Math.ceil(
        hooks
          .filter((hook) => hook.event === event)
          .reduce((total, hook) => total + (hook.timeoutMs ?? DEFAULT_TIMEOUT_MS), 0) / 1_000,
      ) + 1,
    run: (event, nativeInput) => runConfiguredAgentHooks({ context, event, nativeInput }),
  };
}

export async function runNativeConfiguredAgentHooks(input: {
  provider: string;
  event: string;
  serializedContext: string;
  nativeInput: unknown;
}): Promise<ConfiguredAgentHookResult> {
  const event = AgentHookEventSchema.parse(input.event);
  const context = parseContext(input.serializedContext);
  const config = loadPersistedConfig(context.paseoHome).daemon?.agentHooks;
  const hooks =
    config?.enabled === true
      ? ConfiguredAgentHooksSchema.parse(config).hooks.filter((hook) => hook.enabled !== false)
      : [];
  return await runConfiguredAgentHooks({
    context: { ...context, provider: input.provider, hooks },
    event,
    nativeInput: input.nativeInput,
  });
}
