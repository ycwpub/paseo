import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

import { writeProjectConfigForProject } from "../project/project-config-storage.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { ProjectCallAuthorizer, ProjectPermissionDeniedError } from "./project-call-authorizer.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";
import { captureSecurityHttpRequestContent } from "./security-http-request-content.js";

describe("ProjectCallAuthorizer", () => {
  it("resolves Workspace Project identity and rejects a denied RPC with its rule", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-project-policy-"));
    const project = {
      projectId: "project-a",
      rootPath: "/repo/project-a",
      displayName: "Project A",
      customName: null,
    };
    const initialized = await writeProjectConfigForProject({
      paseoHome,
      project,
      config: {
        project: {
          directoryMode: "single",
          permissions: {
            enabled: true,
            defaultAction: "allow",
            rpcRules: [
              {
                id: "deny-delete-agent",
                action: "deny",
                target: { type: "exact", value: "mcp:paseo/delete_agent" },
              },
            ],
          },
        },
      },
      expectedRevision: null,
    });
    expect(initialized.ok).toBe(true);

    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: {
        get: async (workspaceId) =>
          workspaceId === "workspace-a"
            ? {
                workspaceId,
                projectId: project.projectId,
                archivedAt: null,
              }
            : null,
      },
      projectRegistry: {
        get: async (projectId) => (projectId === project.projectId ? project : null),
      },
    });

    await expect(
      authorizer.authorize({
        workspaceId: "workspace-a",
        source: "agent_mcp",
        request: { kind: "rpc", target: "mcp:paseo/delete_agent" },
      }),
    ).rejects.toEqual(
      expect.objectContaining<ProjectPermissionDeniedError>({
        name: "ProjectPermissionDeniedError",
        code: "PROJECT_PERMISSION_DENIED",
        projectId: "project-a",
        target: "mcp:paseo/delete_agent",
        matchedRuleId: "deny-delete-agent",
      }),
    );
  });

  it("authorizes a Project-bound plugin task without requiring a Workspace", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-project-direct-policy-"));
    const project = { projectId: "project-plugin", rootPath: "/repo/project-plugin" };
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome,
          project,
          config: {
            project: {
              directoryMode: "single",
              permissions: {
                enabled: true,
                defaultAction: "deny",
                httpRules: [
                  {
                    id: "allow-plugin-api",
                    action: "allow",
                    protocols: ["https"],
                    hosts: [{ type: "exact", value: "plugin.example.com" }],
                  },
                ],
              },
            },
          },
          expectedRevision: null,
        })
      ).ok,
    ).toBe(true);
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: { get: async () => null },
      projectRegistry: {
        get: async (projectId) => (projectId === project.projectId ? project : null),
      },
    });

    await expect(
      authorizer.authorize({
        projectId: project.projectId,
        source: "plugin_process",
        request: {
          kind: "http",
          url: "https://plugin.example.com/jobs",
          method: "CONNECT",
        },
      }),
    ).resolves.toMatchObject({ allowed: true, matchedRuleId: "allow-plugin-api" });
  });

  it("bypasses HTTP whitelist and blacklist rules while the global proxy is off", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-project-direct-http-"));
    const project = { projectId: "project-direct", rootPath: "/repo/project-direct" };
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome,
          project,
          config: {
            project: {
              permissions: {
                enabled: true,
                defaultAction: "deny",
                httpRules: [
                  {
                    id: "deny-everything",
                    action: "deny",
                    hosts: [{ type: "glob", value: "*" }],
                  },
                ],
              },
            },
          },
          expectedRevision: null,
        })
      ).ok,
    ).toBe(true);
    const auditStore = new ProjectCallAuditStore({ directory: path.join(paseoHome, "audit") });
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      isExternalProxyEnabled: () => false,
      workspaceRegistry: { get: async () => null },
      projectRegistry: {
        get: async (projectId) => (projectId === project.projectId ? project : null),
      },
      auditStore,
    });

    await expect(
      authorizer.authorize({
        projectId: project.projectId,
        source: "managed_http",
        request: {
          kind: "http",
          url: "https://blocked.example.com/jobs",
          method: "GET",
        },
      }),
    ).resolves.toMatchObject({
      allowed: true,
      reason: "policy_disabled",
      matchedRuleId: null,
    });

    expect(
      (
        await new SecurityRequestHistoryStore({ directory: path.join(paseoHome, "audit") }).list({
          scope: "project",
          projectId: project.projectId,
          kind: "external_proxy",
        })
      ).records,
    ).toHaveLength(1);
  });

  it("requires both global and Project HTTP allowlists and rejects either blacklist", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-layered-http-policy-"));
    const project = { projectId: "project-layered", rootPath: "/repo/project-layered" };
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome,
          project,
          config: {
            project: {
              permissions: {
                externalProxy: {
                  enabled: true,
                  rules: [
                    {
                      id: "project-allow-api",
                      action: "allow",
                      hosts: [{ type: "exact", value: "api.example.com" }],
                      path: { type: "prefix", value: "/v1/" },
                    },
                  ],
                },
              },
            },
          },
          expectedRevision: null,
        })
      ).ok,
    ).toBe(true);
    let globalRules = [
      {
        id: "global-allow-api",
        action: "allow" as const,
        hosts: [{ type: "exact" as const, value: "api.example.com" }],
      },
    ];
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      isExternalProxyEnabled: () => true,
      getGlobalExternalProxyPolicy: () => ({ enabled: true, rules: globalRules }),
      workspaceRegistry: { get: async () => null },
      projectRegistry: {
        get: async (projectId) => (projectId === project.projectId ? project : null),
      },
    });

    await expect(
      authorizer.authorize({
        projectId: project.projectId,
        source: "managed_http",
        request: { kind: "http", url: "https://api.example.com/v1/jobs", method: "GET" },
      }),
    ).resolves.toMatchObject({ allowed: true });

    await expect(
      authorizer.authorize({
        projectId: project.projectId,
        source: "managed_http",
        request: { kind: "http", url: "https://api.example.com/v2/jobs", method: "GET" },
      }),
    ).rejects.toMatchObject({ deniedLayer: "project_external_proxy" });

    globalRules = [
      ...globalRules,
      {
        id: "global-deny-api",
        action: "deny" as const,
        hosts: [{ type: "exact" as const, value: "api.example.com" }],
      },
    ];
    await expect(
      authorizer.authorize({
        projectId: project.projectId,
        source: "managed_http",
        request: { kind: "http", url: "https://api.example.com/v1/jobs", method: "GET" },
      }),
    ).rejects.toMatchObject({
      deniedLayer: "global_external_proxy",
      matchedRuleId: "global-deny-api",
    });
  });

  it("records the Project display name and denied layer for an HTTP decision", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-layered-http-history-"));
    const project = {
      projectId: "project-history",
      rootPath: "/repo/project-history",
      displayName: "支付项目",
      customName: "支付排查",
    };
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome,
          project,
          config: {
            project: {
              permissions: {
                externalProxy: {
                  enabled: true,
                  rules: [
                    {
                      id: "deny-api",
                      action: "deny",
                      hosts: [{ type: "exact", value: "api.example.com" }],
                    },
                  ],
                },
              },
            },
          },
          expectedRevision: null,
        })
      ).ok,
    ).toBe(true);
    const auditStore = new ProjectCallAuditStore({ directory: path.join(paseoHome, "audit") });
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      isExternalProxyEnabled: () => true,
      getGlobalExternalProxyPolicy: () => ({ enabled: true, rules: [] }),
      workspaceRegistry: { get: async () => null },
      projectRegistry: {
        get: async (projectId) => (projectId === project.projectId ? project : null),
      },
      auditStore,
    });

    await expect(
      authorizer.authorize({
        projectId: project.projectId,
        source: "managed_http",
        request: {
          kind: "http",
          url: "https://api.example.com/v1/orders?token=secret",
          method: "GET",
        },
        httpRequestContent: await captureSecurityHttpRequestContent({
          url: "https://api.example.com/v1/orders?token=secret",
        }),
      }),
    ).rejects.toMatchObject({ deniedLayer: "project_external_proxy" });

    expect(
      (
        await new SecurityRequestHistoryStore({ directory: path.join(paseoHome, "audit") }).list({
          scope: "project",
          projectId: project.projectId,
          kind: "external_proxy",
        })
      ).records[0],
    ).toMatchObject({
      projectName: "支付排查",
      deniedLayer: "project_external_proxy",
      requestType: { kind: "http", path: "/v1/orders" },
      httpRequestContent: {
        query: "token=%5BREDACTED%5D",
        body: null,
        bodyBytes: 0,
        bodyStatus: "empty",
        redacted: true,
      },
    });
  });
});
