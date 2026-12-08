import { describe, expect, it, vi } from "vitest";
import { runHooksCommand } from "./hooks.js";

function inputFrom(value: string) {
  return {
    async *[Symbol.asyncIterator]() {
      yield value;
    },
  };
}

interface FetchCall {
  url: string;
  init: RequestInit | undefined;
}

interface RecordingFetch {
  send: typeof fetch;
  calls: FetchCall[];
}

function createFetch(): RecordingFetch {
  const calls: FetchCall[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return { ok: true } as Response;
  }) as typeof fetch;
  return { send, calls };
}

describe("runHooksCommand Project audit and configured hooks", () => {
  it("bridges native PreToolUse input to Project tool auditing", async () => {
    const auditNativeProjectToolCall = vi.fn().mockResolvedValue({
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-shell",
      hookStatus: "not_run",
      message: "blocked",
    });
    const stderr: string[] = [];
    let exitCode: number | undefined;

    await runHooksCommand("codex", "ProjectToolAudit", {
      env: {
        PASEO_AGENT_ID: "agent-1",
        PASEO_PROJECT_TOOL_AUDIT_CONTEXT: "context-1",
      },
      input: inputFrom('{"tool_name":"exec_command","tool_input":{"command":"date"}}'),
      fetch: createFetch().send,
      auditNativeProjectToolCall,
      setExitCode: (value) => {
        exitCode = value;
      },
      writeStderr: (value) => stderr.push(value),
    });

    expect(auditNativeProjectToolCall).toHaveBeenCalledWith({
      provider: "codex",
      serializedContext: "context-1",
      nativeInput: {
        tool_name: "exec_command",
        tool_input: { command: "date" },
      },
    });
    expect(exitCode).toBe(2);
    expect(stderr.join("")).toContain("blocked");
  });

  it("fails closed when Project tool audit context is missing", async () => {
    let exitCode: number | undefined;
    const stderr: string[] = [];

    await runHooksCommand("traecli", "ProjectToolAudit", {
      env: { PASEO_AGENT_ID: "agent-1" },
      input: inputFrom('{"tool_name":"Read","tool_input":{}}'),
      fetch: createFetch().send,
      auditNativeProjectToolCall: vi.fn(),
      setExitCode: (value) => {
        exitCode = value;
      },
      writeStderr: (value) => stderr.push(value),
    });

    expect(exitCode).toBe(2);
    expect(stderr.join("")).toContain("context");
  });

  it("bridges configured native Hook input and propagates a blocking decision", async () => {
    const runNativeConfiguredAgentHooks = vi.fn().mockResolvedValue({
      allowed: false,
      failures: [{ hookId: "guard", message: "blocked by guard" }],
    });
    let exitCode: number | undefined;
    const stderr: string[] = [];

    await runHooksCommand("codex", "ConfiguredAgentHook:PreToolUse", {
      env: {
        PASEO_AGENT_ID: "agent-1",
        PASEO_CONFIGURED_AGENT_HOOKS_CONTEXT: "context-1",
      },
      input: inputFrom('{"tool_name":"exec_command"}'),
      fetch: createFetch().send,
      runNativeConfiguredAgentHooks,
      setExitCode: (value) => {
        exitCode = value;
      },
      writeStderr: (value) => stderr.push(value),
    });

    expect(runNativeConfiguredAgentHooks).toHaveBeenCalledWith({
      provider: "codex",
      event: "PreToolUse",
      serializedContext: "context-1",
      nativeInput: { tool_name: "exec_command" },
    });
    expect(exitCode).toBe(2);
    expect(stderr.join("")).toContain("blocked by guard");
  });
});
