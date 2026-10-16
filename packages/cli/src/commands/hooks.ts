import { Command } from "commander";
import { resolveHookActivity, type AgentHookActivityState } from "@getpaseo/server/agent-hooks";
import { auditNativeProjectToolCall, runNativeConfiguredAgentHooks } from "@getpaseo/server";

interface HookEnvironment {
  PASEO_TERMINAL_ID?: string;
  PASEO_ACTIVITY_TOKEN?: string;
  PASEO_TERMINAL_ACTIVITY_URL?: string;
  PASEO_AGENT_ID?: string;
  PASEO_PROJECT_TOOL_AUDIT_CONTEXT?: string;
  PASEO_CONFIGURED_AGENT_HOOKS_CONTEXT?: string;
}

interface HookInput {
  [Symbol.asyncIterator](): AsyncIterator<string | Buffer>;
  isTTY?: boolean;
}

interface HooksRuntime {
  env: HookEnvironment;
  input: HookInput;
  fetch: typeof fetch;
  auditNativeProjectToolCall?: typeof auditNativeProjectToolCall;
  runNativeConfiguredAgentHooks?: typeof runNativeConfiguredAgentHooks;
  setExitCode?: (value: number) => void;
  writeStderr?: (value: string) => void;
}

export function createHooksCommand(): Command {
  return new Command("hooks")
    .description("Record agent hook activity")
    .argument("<agent>", "Agent hook source")
    .argument("<event>", "Agent hook event")
    .action((agent: string, event: string) => runHooksCommand(agent, event));
}

export async function runHooksCommand(
  agent: string,
  event: string,
  runtime: HooksRuntime = {
    env: process.env,
    input: process.stdin,
    fetch,
  },
): Promise<void> {
  if (event === "ProjectToolAudit") {
    await runProjectToolAuditCommand(agent, runtime);
    return;
  }
  if (event.startsWith("ConfiguredAgentHook:")) {
    await runConfiguredAgentHookCommand(agent, event.slice("ConfiguredAgentHook:".length), runtime);
    return;
  }
  const target = resolveTarget(runtime.env);
  if (!target) return;

  const state = await resolveHookActivity({
    provider: agent,
    event,
    input: {
      isTTY: runtime.input.isTTY,
      read: () => readInput(runtime.input),
    },
  });
  if (!state) return;

  await postActivity(target, state, runtime.fetch);
}

async function runConfiguredAgentHookCommand(
  agent: string,
  event: string,
  runtime: HooksRuntime,
): Promise<void> {
  const setExitCode = runtime.setExitCode ?? ((value: number) => (process.exitCode = value));
  const writeStderr = runtime.writeStderr ?? ((value: string) => process.stderr.write(value));
  const context = runtime.env.PASEO_CONFIGURED_AGENT_HOOKS_CONTEXT;
  if (!context) {
    writeStderr("Configured Agent Hook failed: missing Hook context\n");
    setExitCode(2);
    return;
  }
  const rawInput = await readInput(runtime.input);
  let nativeInput: unknown = null;
  if (rawInput) {
    try {
      nativeInput = JSON.parse(rawInput);
    } catch {
      writeStderr("Configured Agent Hook failed: invalid native Hook JSON\n");
      setExitCode(2);
      return;
    }
  }
  try {
    const result = await (runtime.runNativeConfiguredAgentHooks ?? runNativeConfiguredAgentHooks)({
      provider: agent,
      event,
      serializedContext: context,
      nativeInput,
    });
    if (result.failures.length > 0) {
      writeStderr(`${result.failures.map((failure) => failure.message).join("\n")}\n`);
    }
    if (!result.allowed) setExitCode(2);
  } catch (error) {
    writeStderr(
      `Configured Agent Hook failed: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    setExitCode(2);
  }
}

async function runProjectToolAuditCommand(agent: string, runtime: HooksRuntime): Promise<void> {
  const setExitCode = runtime.setExitCode ?? ((value: number) => (process.exitCode = value));
  const writeStderr = runtime.writeStderr ?? ((value: string) => process.stderr.write(value));
  const deny = (message: string) => {
    writeStderr(`Project tool audit denied: ${message}\n`);
    setExitCode(2);
  };
  try {
    if (!runtime.env.PASEO_AGENT_ID) {
      deny("missing Paseo Agent context");
      return;
    }
    const serializedContext = runtime.env.PASEO_PROJECT_TOOL_AUDIT_CONTEXT;
    if (!serializedContext) {
      deny("missing Project tool audit context");
      return;
    }
    const rawInput = await readInput(runtime.input);
    if (!rawInput) {
      deny("missing native PreToolUse input");
      return;
    }
    let nativeInput: unknown;
    try {
      nativeInput = JSON.parse(rawInput);
    } catch {
      deny("invalid native PreToolUse JSON");
      return;
    }
    const result = await (runtime.auditNativeProjectToolCall ?? auditNativeProjectToolCall)({
      provider: agent,
      serializedContext,
      nativeInput,
    });
    if (!result.allowed) {
      deny(result.message ?? result.reason);
    }
  } catch (error) {
    deny(error instanceof Error ? error.message : "tool audit failed");
  }
}

function resolveTarget(env: HookEnvironment) {
  const terminalId = env.PASEO_TERMINAL_ID;
  const token = env.PASEO_ACTIVITY_TOKEN;
  const url = env.PASEO_TERMINAL_ACTIVITY_URL;

  if (!terminalId || !token || !url) return null;
  return { terminalId, token, url };
}

async function readInput(input: HookInput): Promise<string | null> {
  const iterator = input[Symbol.asyncIterator]();
  const chunks: string[] = [];

  while (true) {
    const next = await withTimeout(iterator.next(), 100);
    if (!next) {
      await iterator.return?.();
      return null;
    }
    if (next.done) return chunks.join("");
    chunks.push(String(next.value));
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timeout: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<null>((resolve) => {
        timeout = setTimeout(() => resolve(null), ms);
      }),
    ]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

async function postActivity(
  target: { terminalId: string; token: string; url: string },
  state: AgentHookActivityState,
  send: typeof fetch,
): Promise<void> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 500);

  try {
    await send(target.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        terminalId: target.terminalId,
        token: target.token,
        state,
      }),
      signal: controller.signal,
    });
  } catch {
    return;
  } finally {
    clearTimeout(timeout);
  }
}
