import { describe, expect, it, vi } from "vitest";
import type { ProjectToolAuditPolicy } from "@getpaseo/protocol/messages";
import {
  auditProjectToolCall,
  runProjectToolAuditHook,
  type ProjectToolAuditInvocation,
} from "./project-tool-auditor.js";

const invocation: ProjectToolAuditInvocation = {
  version: 1,
  provider: "codex",
  projectId: "project-1",
  workspaceId: "workspace-1",
  agentId: "agent-1",
  cwd: "/tmp/project",
  callId: "call-1",
  tool: {
    name: "exec_command",
    input: { command: "printf hello", access_token: "secret-value" },
  },
};

function policy(overrides: Partial<ProjectToolAuditPolicy> = {}): ProjectToolAuditPolicy {
  return {
    enabled: true,
    defaultAction: "allow",
    rules: [{ id: "allow-all", action: "allow", tool: { type: "exact", value: "*" } }],
    ...overrides,
  };
}

describe("Project tool auditor", () => {
  it("passes normalized command parameters into static policy matching and audit history", async () => {
    const appendAudit = vi.fn();
    const result = await auditProjectToolCall({
      policy: policy({
        defaultAction: "deny",
        rules: [
          {
            id: "allow-status",
            action: "allow",
            tool: { type: "exact", value: "exec_command" },
            parameters: { type: "exact", value: "printf hello" },
          },
        ],
      }),
      invocation,
      appendAudit,
    });

    expect(result).toMatchObject({ allowed: true, reason: "matched_allow" });
    expect(appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({ parameters: "printf hello" }),
    );
  });

  it("rejects a blacklisted tool without invoking the hook", async () => {
    const runHook = vi.fn();

    const result = await auditProjectToolCall({
      policy: policy({
        rules: [
          {
            id: "deny-shell",
            action: "deny",
            providers: ["codex"],
            tool: { type: "exact", value: "exec_command" },
          },
        ],
        hook: { command: "/bin/should-not-run" },
      }),
      invocation,
      runHook,
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-shell",
      hookStatus: "not_run",
    });
    expect(runHook).not.toHaveBeenCalled();
  });

  it("allows only when the configured hook returns valid allow JSON", async () => {
    const runHook = vi.fn().mockResolvedValue({
      stdout: '{"allow":true,"reason":"reviewed"}',
      stderr: "",
      exitCode: 0,
    });

    const result = await auditProjectToolCall({
      policy: policy({ hook: { command: "/usr/local/bin/review" } }),
      invocation,
      runHook,
    });

    expect(result).toMatchObject({
      allowed: true,
      reason: "hook_allowed",
      hookStatus: "allowed",
      message: "reviewed",
    });
  });

  it.each([
    [
      "explicit denial",
      { stdout: '{"allow":false,"reason":"dangerous"}', stderr: "", exitCode: 0 },
      "dangerous",
    ],
    ["non-zero exit", { stdout: "", stderr: "failed", exitCode: 1 }, "Hook exited with code 1"],
    ["invalid output", { stdout: "yes", stderr: "", exitCode: 0 }, "invalid JSON"],
  ])("fails closed for %s", async (_name, hookResult, expectedMessage) => {
    const result = await auditProjectToolCall({
      policy: policy({ hook: { command: "/usr/local/bin/review" } }),
      invocation,
      runHook: vi.fn().mockResolvedValue(hookResult),
    });

    expect(result.allowed).toBe(false);
    expect(result.message).toContain(expectedMessage);
  });

  it("fails closed when the hook runner throws", async () => {
    const result = await auditProjectToolCall({
      policy: policy({ hook: { command: "/usr/local/bin/review" } }),
      invocation,
      runHook: vi.fn().mockRejectedValue(new Error("timed out")),
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "hook_failed",
      hookStatus: "failed",
      message: "timed out",
    });
  });

  it("runs a command with JSON stdin and parses its response", async () => {
    const result = await runProjectToolAuditHook({
      hook: {
        command: process.execPath,
        args: [
          "-e",
          "let body='';process.stdin.on('data',c=>body+=c);process.stdin.on('end',()=>process.stdout.write(JSON.stringify({allow:JSON.parse(body).tool.name==='exec_command'})))",
        ],
        timeoutMs: 2_000,
      },
      invocation,
    });

    expect(result).toEqual({
      stdout: '{"allow":true}',
      stderr: "",
      exitCode: 0,
    });
  });

  it("terminates a hook that exceeds its configured timeout", async () => {
    await expect(
      runProjectToolAuditHook({
        hook: {
          command: process.execPath,
          args: ["-e", "setTimeout(() => {}, 5000)"],
          timeoutMs: 100,
        },
        invocation: { ...invocation, cwd: process.cwd() },
      }),
    ).rejects.toThrow("timed out after 100ms");
  });

  it("does not leak unrelated daemon environment variables into the hook", async () => {
    process.env.PASEO_TOOL_AUDIT_TEST_SECRET = "must-not-leak";
    try {
      const result = await runProjectToolAuditHook({
        hook: {
          command: process.execPath,
          args: [
            "-e",
            "process.stdout.write(JSON.stringify({allow:process.env.PASEO_TOOL_AUDIT_TEST_SECRET===undefined && process.env.EXPLICIT_VALUE==='visible'}))",
          ],
          env: { EXPLICIT_VALUE: "visible" },
        },
        invocation: { ...invocation, cwd: process.cwd() },
      });

      expect(JSON.parse(result.stdout)).toEqual({ allow: true });
    } finally {
      delete process.env.PASEO_TOOL_AUDIT_TEST_SECRET;
    }
  });

  it("records metadata without persisting tool input or hook output", async () => {
    const appendAudit = vi.fn();

    await auditProjectToolCall({
      policy: policy(),
      invocation,
      appendAudit,
    });

    expect(appendAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        projectId: "project-1",
        provider: "codex",
        toolName: "exec_command",
        allowed: true,
      }),
    );
    const serialized = JSON.stringify(appendAudit.mock.calls);
    expect(serialized).not.toContain("secret-value");
    expect(serialized).not.toContain("access_token");
  });

  it("requires both global and Project tool allowlists", async () => {
    const result = await auditProjectToolCall({
      policies: {
        global: policy({
          rules: [
            {
              id: "global-allow-shell",
              action: "allow",
              providers: ["codex"],
              tool: { type: "exact", value: "exec_command" },
            },
          ],
        }),
        project: policy({
          rules: [
            {
              id: "project-allow-read",
              action: "allow",
              providers: ["codex"],
              tool: { type: "exact", value: "read_file" },
            },
          ],
        }),
      },
      invocation,
    });

    expect(result).toMatchObject({
      allowed: false,
      reason: "allowlist_miss",
      deniedLayer: "project_tool_audit",
    });
  });

  it("runs global and Project hooks in order after static policies pass", async () => {
    const order: string[] = [];
    const result = await auditProjectToolCall({
      policies: {
        global: policy({ hook: { command: "global" } }),
        project: policy({ hook: { command: "project" } }),
      },
      invocation,
      runHook: vi.fn(async ({ hook }) => {
        order.push(hook.command);
        return { stdout: '{"allow":true}', stderr: "", exitCode: 0 };
      }),
    });

    expect(order).toEqual(["global", "project"]);
    expect(result).toMatchObject({ allowed: true, hookStatus: "allowed" });
  });
});
