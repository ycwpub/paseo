import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { ConfiguredAgentHooks } from "@getpaseo/protocol/messages";
import {
  createConfiguredAgentHooksLaunchContext,
  runConfiguredAgentHooks,
  runNativeConfiguredAgentHooks,
} from "./configured-agent-hooks.js";

const config: ConfiguredAgentHooks = {
  enabled: true,
  hooks: [
    {
      id: "first",
      event: "PreToolUse",
      command: "/bin/first",
      args: ["--check"],
      env: { POLICY: "one" },
      failureMode: "continue",
    },
    {
      id: "second",
      event: "PreToolUse",
      command: "/bin/second",
      failureMode: "block",
      timeoutMs: 2_000,
    },
    {
      id: "stop",
      event: "Stop",
      command: "/bin/stop",
      failureMode: "block",
    },
  ],
};

describe("configured Agent Hooks", () => {
  it("runs matching hooks sequentially with JSON stdin and Agent environment", async () => {
    const calls: Array<{
      command: string;
      args: string[];
      input: string;
      env: Record<string, string>;
    }> = [];
    const result = await runConfiguredAgentHooks({
      context: {
        version: 1,
        provider: "codex",
        agentId: "agent-1",
        cwd: "/repo",
        hooks: config.hooks,
      },
      event: "PreToolUse",
      nativeInput: { tool_name: "exec_command" },
      execute: async (input) => {
        calls.push({
          command: input.command,
          args: input.args,
          input: input.stdin,
          env: input.env,
        });
        return { exitCode: 0, stderr: "" };
      },
    });

    expect(result).toEqual({ allowed: true, failures: [] });
    expect(calls.map((call) => call.command)).toEqual(["/bin/first", "/bin/second"]);
    expect(calls[0]).toMatchObject({
      args: ["--check"],
      input: '{"tool_name":"exec_command"}',
      env: {
        POLICY: "one",
        PASEO_HOOK_EVENT: "PreToolUse",
        PASEO_AGENT_PROVIDER: "codex",
        PASEO_AGENT_ID: "agent-1",
        PASEO_AGENT_CWD: "/repo",
      },
    });
  });

  it("blocks only blockable events when a blocking hook fails", async () => {
    const fail = async () => ({ exitCode: 7, stderr: "policy denied" });
    await expect(
      runConfiguredAgentHooks({
        context: {
          version: 1,
          provider: "claude",
          agentId: "agent-1",
          cwd: "/repo",
          hooks: config.hooks,
        },
        event: "PreToolUse",
        nativeInput: {},
        execute: fail,
      }),
    ).resolves.toMatchObject({
      allowed: false,
      failures: [{ hookId: "first" }, { hookId: "second" }],
    });
    await expect(
      runConfiguredAgentHooks({
        context: {
          version: 1,
          provider: "claude",
          agentId: "agent-1",
          cwd: "/repo",
          hooks: config.hooks,
        },
        event: "Stop",
        nativeInput: {},
        execute: fail,
      }),
    ).resolves.toMatchObject({ allowed: true, failures: [{ hookId: "stop" }] });
  });

  it("round-trips launch context and rejects invalid native context", async () => {
    const launch = createConfiguredAgentHooksLaunchContext({
      config,
      paseoHome: "/tmp/paseo",
      provider: "trae",
      agentId: "agent-1",
      cwd: "/repo",
    });
    expect(launch?.env.PASEO_CONFIGURED_AGENT_HOOKS_CONTEXT).toMatch(/^[A-Za-z0-9_-]+$/u);
    expect(launch?.nativeEvents).toEqual(["PreToolUse", "Stop"]);
    await expect(
      runNativeConfiguredAgentHooks({
        provider: "trae",
        event: "PreToolUse",
        serializedContext: "invalid",
        nativeInput: {},
      }),
    ).rejects.toThrow("Invalid configured Agent Hook context");
  });

  it("returns no launch context while globally disabled", () => {
    expect(
      createConfiguredAgentHooksLaunchContext({
        config: { enabled: false, hooks: config.hooks },
        paseoHome: "/tmp/paseo",
        provider: "codex",
        agentId: "agent-1",
        cwd: "/repo",
      }),
    ).toBeNull();
  });

  it("keeps Hook commands out of Provider env and loads them from daemon config", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-configured-hook-native-"));
    const script = 'process.stdin.resume();process.stdin.on("end",()=>process.exit(0));';
    writeFileSync(
      path.join(paseoHome, "config.json"),
      JSON.stringify({
        version: 1,
        daemon: {
          agentHooks: {
            enabled: true,
            hooks: [
              {
                id: "native",
                event: "PreToolUse",
                command: process.execPath,
                args: ["-e", script],
                failureMode: "block",
              },
            ],
          },
        },
      }),
    );
    try {
      const launch = createConfiguredAgentHooksLaunchContext({
        config: {
          enabled: true,
          hooks: [
            {
              id: "native",
              event: "PreToolUse",
              command: process.execPath,
              args: ["-e", script],
              failureMode: "block",
            },
          ],
        },
        paseoHome,
        provider: "codex",
        agentId: "agent-native",
        cwd: paseoHome,
      });
      const serialized = launch?.env.PASEO_CONFIGURED_AGENT_HOOKS_CONTEXT;
      expect(serialized).toBeTruthy();
      expect(Buffer.from(serialized!, "base64url").toString("utf8")).not.toContain(
        process.execPath,
      );
      await expect(
        runNativeConfiguredAgentHooks({
          provider: "codex",
          event: "PreToolUse",
          serializedContext: serialized!,
          nativeInput: { tool_name: "Read" },
        }),
      ).resolves.toEqual({ allowed: true, failures: [] });
    } finally {
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });

  it("executes a real command with Hook stdin and environment", async () => {
    const script =
      'let value="";process.stdin.on("data",c=>value+=c);process.stdin.on("end",()=>process.exit(value.includes("hello")&&process.env.PASEO_HOOK_EVENT==="UserPromptSubmit"?0:9));';
    await expect(
      runConfiguredAgentHooks({
        context: {
          version: 1,
          provider: "codex",
          agentId: "agent-real",
          cwd: process.cwd(),
          hooks: [
            {
              id: "real",
              event: "UserPromptSubmit",
              command: process.execPath,
              args: ["-e", script],
              failureMode: "block",
              timeoutMs: 2_000,
            },
          ],
        },
        event: "UserPromptSubmit",
        nativeInput: { prompt: "hello" },
      }),
    ).resolves.toEqual({ allowed: true, failures: [] });
  });

  it("bounds execution time and blocks a configured pre-event on timeout", async () => {
    await expect(
      runConfiguredAgentHooks({
        context: {
          version: 1,
          provider: "claude",
          agentId: "agent-timeout",
          cwd: process.cwd(),
          hooks: [
            {
              id: "slow",
              event: "PreToolUse",
              command: process.execPath,
              args: ["-e", "setTimeout(() => {}, 10000)"],
              timeoutMs: 100,
              failureMode: "block",
            },
          ],
        },
        event: "PreToolUse",
        nativeInput: {},
      }),
    ).resolves.toEqual({
      allowed: false,
      failures: [
        { hookId: "slow", message: "Hook slow 失败（退出码 unknown）：timed out after 100ms" },
      ],
    });
  });
});
