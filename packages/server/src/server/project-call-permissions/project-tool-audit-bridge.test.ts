import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveGlobalProjectConfigPath } from "../project/project-config-storage.js";
import {
  auditNativeProjectToolCall,
  createProjectToolAuditLaunchContext,
} from "./project-tool-audit-bridge.js";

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
          toolAudit: { enabled: true, defaultAction: "allow" },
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
            toolAudit: { enabled: true, defaultAction: "deny" },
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
    ).resolves.toMatchObject({ allowed: false, reason: "default_deny" });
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
});
