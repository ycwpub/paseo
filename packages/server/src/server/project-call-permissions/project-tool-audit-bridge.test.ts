import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveGlobalProjectConfigPath } from "../project/project-config-storage.js";
import {
  auditNativeProjectToolCall,
  createProjectToolAuditLaunchContext,
} from "./project-tool-audit-bridge.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function createProjectConfig(config: Record<string, unknown>): {
  paseoHome: string;
  projectId: string;
  rootPath: string;
} {
  const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-tool-audit-"));
  tempDirs.push(paseoHome);
  const projectId = "project-1";
  const rootPath = path.join(paseoHome, "source");
  mkdirSync(rootPath, { recursive: true });
  const configPath = resolveGlobalProjectConfigPath(paseoHome, projectId);
  mkdirSync(path.dirname(configPath), { recursive: true });
  writeFileSync(configPath, JSON.stringify(config), "utf8");
  return { paseoHome, projectId, rootPath };
}

describe("Project tool audit bridge", () => {
  it("stays wired into daemon Agent launch context", () => {
    const bootstrap = readFileSync(new URL("../bootstrap.ts", import.meta.url), "utf8");

    expect(bootstrap).toContain("createProjectToolAuditLaunchContext");
    expect(bootstrap).toContain("setProjectToolAuditLaunchContextFactory");
  });

  it("re-reads Project config for every Claude audit", async () => {
    const project = createProjectConfig({
      project: {
        permissions: {
          toolAudit: {
            enabled: true,
            defaultAction: "allow",
            rules: [{ id: "allow-all", action: "allow", tool: { type: "exact", value: "*" } }],
          },
        },
      },
    });
    const context = createProjectToolAuditLaunchContext({
      ...project,
      workspaceId: "workspace-1",
      agentId: "agent-1",
      provider: "codex",
      cwd: project.rootPath,
      hookCliPath: "/opt/paseo/bin/paseo",
    });

    await expect(
      context.projectToolAuditor.audit({
        provider: "claude",
        toolName: "Read",
        toolInput: { file_path: "README.md" },
      }),
    ).resolves.toMatchObject({ allowed: true });

    const configPath = resolveGlobalProjectConfigPath(project.paseoHome, project.projectId);
    writeFileSync(
      configPath,
      JSON.stringify({
        project: {
          permissions: {
            toolAudit: {
              enabled: true,
              rules: [
                {
                  id: "deny-read",
                  action: "deny",
                  providers: ["claude"],
                  tool: { type: "exact", value: "Read" },
                },
              ],
            },
          },
        },
      }),
      "utf8",
    );

    await expect(
      context.projectToolAuditor.audit({
        provider: "claude",
        toolName: "Read",
        toolInput: { file_path: "README.md" },
      }),
    ).resolves.toMatchObject({
      allowed: false,
      reason: "matched_deny",
      deniedLayer: "project_tool_audit",
    });
    expect(context.projectToolAuditHook.command).toContain("ProjectToolAudit");
    expect(context.env.PASEO_PROJECT_TOOL_AUDIT_CONTEXT).toBeTruthy();
  });

  it("normalizes a native Codex hook payload and applies the latest policy", async () => {
    const project = createProjectConfig({
      project: {
        permissions: {
          toolAudit: {
            enabled: true,
            defaultAction: "allow",
            rules: [
              {
                id: "deny-shell",
                action: "deny",
                tool: { type: "exact", value: "exec_command" },
              },
            ],
          },
        },
      },
    });
    const context = createProjectToolAuditLaunchContext({
      ...project,
      workspaceId: "workspace-1",
      agentId: "agent-1",
      provider: "codex",
      cwd: project.rootPath,
      hookCliPath: "paseo",
    });

    await expect(
      auditNativeProjectToolCall({
        provider: "codex",
        serializedContext: context.env.PASEO_PROJECT_TOOL_AUDIT_CONTEXT!,
        nativeInput: {
          tool_name: "exec_command",
          tool_input: { command: "printf hello" },
          tool_use_id: "call-1",
        },
      }),
    ).resolves.toMatchObject({
      allowed: false,
      reason: "matched_deny",
      matchedRuleId: "deny-shell",
    });
  });

  it("fails closed for malformed native context", async () => {
    await expect(
      auditNativeProjectToolCall({
        provider: "traecli",
        serializedContext: "not-base64-json",
        nativeInput: { tool_name: "Read", tool_input: {} },
      }),
    ).rejects.toThrow("Invalid Project tool audit context");
  });

  it("applies global tool audit without a Project binding", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-global-tool-audit-"));
    tempDirs.push(paseoHome);
    writeFileSync(
      path.join(paseoHome, "config.json"),
      JSON.stringify({
        daemon: {
          toolAudit: {
            enabled: true,
            rules: [
              {
                id: "global-deny-shell",
                action: "deny",
                providers: ["codex"],
                tool: { type: "exact", value: "exec_command" },
              },
            ],
          },
        },
      }),
      "utf8",
    );
    const context = createProjectToolAuditLaunchContext({
      paseoHome,
      projectId: null,
      provider: "codex",
      rootPath: null,
      agentId: "agent-global",
      cwd: paseoHome,
      hookCliPath: "paseo",
    });

    await expect(
      context.projectToolAuditor.audit({
        provider: "codex",
        toolName: "exec_command",
        toolInput: { command: "date" },
      }),
    ).resolves.toMatchObject({
      allowed: false,
      deniedLayer: "global_tool_audit",
      matchedRuleId: "global-deny-shell",
    });

    const history = await new SecurityRequestHistoryStore({
      directory: path.join(paseoHome, "audit"),
    }).list({
      scope: "global",
      kind: "tool_audit",
    });
    expect(history.records).toEqual([
      expect.objectContaining({
        projectId: null,
        deniedLayer: "global_tool_audit",
        requestType: {
          kind: "tool",
          provider: "codex",
          toolName: "exec_command",
          parameters: "date",
        },
      }),
    ]);
    expect(
      readFileSync(path.join(paseoHome, "audit", "project-tool-audit.jsonl"), "utf8"),
    ).toContain('"parameters":"date"');
  });

  it("records tool history while auditing is disabled without intercepting the call", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-disabled-tool-audit-"));
    tempDirs.push(paseoHome);
    const context = createProjectToolAuditLaunchContext({
      paseoHome,
      projectId: null,
      provider: "codex",
      rootPath: null,
      agentId: "agent-observed",
      cwd: paseoHome,
      hookCliPath: "paseo",
    });

    await expect(
      context.projectToolAuditor.audit({
        provider: "codex",
        toolName: "exec_command",
        toolInput: { command: "git status" },
      }),
    ).resolves.toMatchObject({
      allowed: true,
      hookStatus: "not_run",
    });

    const history = await new SecurityRequestHistoryStore({
      directory: path.join(paseoHome, "audit"),
    }).list({ scope: "global", kind: "tool_audit" });
    expect(history.records).toHaveLength(1);
    expect(history.records[0]?.requestType).toMatchObject({
      kind: "tool",
      provider: "codex",
      toolName: "exec_command",
      parameters: "git status",
    });
  });
});
