import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { ProjectNetworkEnforcer } from "./project-network-enforcer.js";
import { prepareProjectAgentNetworkEnvironment } from "./project-agent-network-boundary.js";
import { installProjectTerminalNetworkBoundary } from "./project-terminal-network-boundary.js";
import { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";
import { resolveGlobalProjectConfigPath } from "../project/project-config-storage.js";

describe("Project proxy observation while enforcement is off", () => {
  it("prepares recording for new scoped tasks without requiring an isolation adapter", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-observation-"));
    const prepare = vi.fn(async () => ({
      HTTP_PROXY: "http://paseo:abcdefghijklmnop@127.0.0.1:43123",
    }));
    const dependencies = {
      paseoHome,
      isExternalProxyEnabled: () => false,
      workspaceRegistry: {
        get: async () => ({ projectId: "project-a" }),
      },
      projectRegistry: {
        get: async () => ({ projectId: "project-a", rootPath: null }),
      },
      recorder: { prepare },
    };
    try {
      const enforcer = new ProjectNetworkEnforcer(dependencies);
      await expect(
        enforcer.prepareExecutionEnvironment("workspace-a", "agent_process"),
      ).resolves.toEqual({
        HTTP_PROXY: "http://paseo:abcdefghijklmnop@127.0.0.1:43123",
      });
      expect(prepare).toHaveBeenCalledWith({
        projectId: "project-a",
        workspaceId: "workspace-a",
        source: "agent_process",
      });
      await expect(
        enforcer.prepareProjectExecutionEnvironment("project-a", "workflow_process"),
      ).resolves.toHaveProperty("HTTP_PROXY");
      await expect(
        enforcer.prepareScopedExecutionEnvironment({ source: "unscoped" }),
      ).resolves.toEqual({});
    } finally {
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });

  it("injects recording into Linux Agent and terminal launches without kernel isolation", async () => {
    const env = { HTTP_PROXY: "http://paseo:abcdefghijklmnop@127.0.0.1:43123" };
    const prepare = vi.fn(async () => env);
    expect(
      await prepareProjectAgentNetworkEnvironment({
        platform: "linux",
        workspaceId: "workspace-a",
        enforcer: { prepareScopedExecutionEnvironment: prepare },
      }),
    ).toEqual({ ...env, PASEO_WORKSPACE_ID: "workspace-a" });
    const launch = vi.fn(async () => null);
    const manager = { createTerminal: launch };
    installProjectTerminalNetworkBoundary({
      platform: "linux",
      manager,
      enforcer: { prepareExecutionEnvironment: prepare },
    });
    await manager.createTerminal({ workspaceId: "workspace-a", cwd: tmpdir() });
    expect(launch).toHaveBeenCalledWith({ env, workspaceId: "workspace-a", cwd: tmpdir() });
  });

  it("records requests while off even when an unused Project rule configuration is malformed", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-observation-policy-"));
    const configPath = resolveGlobalProjectConfigPath(paseoHome, "project-a");
    mkdirSync(path.dirname(configPath), { recursive: true });
    writeFileSync(configPath, "{broken");
    let enabled = false;
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: { get: async () => ({ projectId: "project-a" }) },
      projectRegistry: { get: async () => ({ projectId: "project-a", rootPath: null }) },
      isExternalProxyEnabled: () => enabled,
      auditStore: new ProjectCallAuditStore({ directory: paseoHome }),
    });
    const input = {
      projectId: "project-a",
      source: "agent_process",
      request: { kind: "http" as const, method: "GET", url: "https://example.com/" },
    };
    try {
      await expect(authorizer.authorize(input)).resolves.toMatchObject({
        allowed: true,
        reason: "policy_disabled",
      });
      expect(
        (
          await new SecurityRequestHistoryStore({ directory: paseoHome }).list({
            scope: "global",
            kind: "external_proxy",
          })
        ).records,
      ).toHaveLength(1);
      enabled = true;
      await expect(authorizer.authorize(input)).rejects.toThrow("无法读取 Project 权限配置");
    } finally {
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
});
