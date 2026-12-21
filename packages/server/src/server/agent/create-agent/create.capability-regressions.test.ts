import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { createProviderSnapshotManagerStub } from "../../test-utils/session-stubs.js";
import { createAgentCommand } from "./create.js";
import type { ManagedAgent } from "../agent-manager.js";
import { CloudDocumentCacheService } from "../../knowledge/cloud-cache/service.js";
import { CloudDocumentAuthenticationError } from "../../knowledge/cloud-cache/source.js";

test("S1 create keeps the prepared Host network overlay separate from caller env", async () => {
  const snapshot = { id: "agent-network", provider: "codex", cwd: "/tmp" } as ManagedAgent;
  const createAgent = vi.fn<
    Parameters<typeof createAgentCommand>[0]["agentManager"]["createAgent"]
  >(async () => snapshot);
  const env = { CALLER_ENV: "caller", NETWORK_ENV: "caller-value" };
  const prepareExecutionEnvironment = vi.fn(async () => ({ NETWORK_ENV: "host-value" }));
  await createAgentCommand(
    {
      agentManager: { createAgent } as unknown as Parameters<
        typeof createAgentCommand
      >[0]["agentManager"],
      agentStorage: {} as Parameters<typeof createAgentCommand>[0]["agentStorage"],
      logger: createTestLogger(),
      providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      projectNetworkEnforcer: {
        prepareExecutionEnvironment,
      } as unknown as Parameters<typeof createAgentCommand>[0]["projectNetworkEnforcer"],
    },
    {
      kind: "session",
      config: { provider: "codex", cwd: "/tmp" },
      workspaceId: "ws-network",
      labels: {},
      provisionalTitle: null,
      firstAgentContext: { attachments: [] },
      env,
      buildSessionConfig: async (config) => ({ sessionConfig: config }),
    },
  );
  expect(prepareExecutionEnvironment).toHaveBeenCalledWith("ws-network", "agent_process");
  expect(createAgent.mock.calls[0]?.[2]).toMatchObject({
    env: { CALLER_ENV: "caller", NETWORK_ENV: "caller-value" },
    launchEnvOverlay: { NETWORK_ENV: "host-value" },
  });
  expect(env).toEqual({ CALLER_ENV: "caller", NETWORK_ENV: "caller-value" });
});

test("create skips collection proxy preparation for providers that opt out", async () => {
  const snapshot = { id: "agent-doubao", provider: "doubao", cwd: "/tmp" } as ManagedAgent;
  const createAgent = vi.fn<
    Parameters<typeof createAgentCommand>[0]["agentManager"]["createAgent"]
  >(async () => snapshot);
  const prepareExecutionEnvironment = vi.fn(async () => ({
    HTTP_PROXY: "http://paseo:token@127.0.0.1:12541",
  }));
  const providerSkipsCollectionEgressProxy = vi.fn((provider: string) => provider === "doubao");
  await createAgentCommand(
    {
      agentManager: { createAgent } as unknown as Parameters<
        typeof createAgentCommand
      >[0]["agentManager"],
      agentStorage: {} as Parameters<typeof createAgentCommand>[0]["agentStorage"],
      logger: createTestLogger(),
      providerSnapshotManager: createProviderSnapshotManagerStub().manager,
      projectNetworkEnforcer: {
        prepareExecutionEnvironment,
      } as unknown as Parameters<typeof createAgentCommand>[0]["projectNetworkEnforcer"],
      providerSkipsCollectionEgressProxy,
    },
    {
      kind: "session",
      config: { provider: "doubao", cwd: "/tmp" },
      workspaceId: "ws-network",
      labels: {},
      provisionalTitle: null,
      firstAgentContext: { attachments: [] },
      buildSessionConfig: async (config) => ({ sessionConfig: config }),
    },
  );
  expect(providerSkipsCollectionEgressProxy).toHaveBeenCalledWith("doubao");
  expect(prepareExecutionEnvironment).not.toHaveBeenCalled();
  expect(createAgent.mock.calls[0]?.[2]?.launchEnvOverlay).toBeUndefined();
});
test("mcp create injects Project context for child agents in an existing workspace", async () => {
  const root = mkdtempSync(join(tmpdir(), "paseo-create-project-context-"));
  const workspaceDirectory = join(root, "worktree");
  mkdirSync(workspaceDirectory, { recursive: true });
  writeFileSync(
    join(root, "paseo.json"),
    JSON.stringify({
      project: {
        directoryMode: "multiple",
        directories: {
          project: [".", "../facade"],
          knowledge: ["docs/rules"],
          indexSkill: [".paseo/index"],
          workspaceData: [".paseo/workspaces"],
        },
      },
    }),
  );
  const snapshot = {
    id: "agent-project-context",
    provider: "claude",
    cwd: workspaceDirectory,
    runtimeInfo: null,
  } as ManagedAgent;
  const createAgent = vi.fn(async () => snapshot);
  const dependencies: Parameters<typeof createAgentCommand>[0] = {
    agentManager: {
      createAgent,
    } as unknown as Parameters<typeof createAgentCommand>[0]["agentManager"],
    agentStorage: {} as Parameters<typeof createAgentCommand>[0]["agentStorage"],
    logger: createTestLogger(),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    projectRegistry: {
      get: vi.fn(async () => ({
        projectId: "prj_context",
        rootPath: root,
        kind: "git",
        displayName: "Context project",
        customName: null,
        createdAt: new Date(0).toISOString(),
        updatedAt: new Date(0).toISOString(),
        archivedAt: null,
      })),
    },
    workspaceRegistry: {
      get: vi.fn(async () => ({
        workspaceId: "ws-context",
        projectId: "prj_context",
        cwd: workspaceDirectory,
        displayName: "Context workspace",
        title: null,
      })),
    },
  } as Parameters<typeof createAgentCommand>[0];
  try {
    await createAgentCommand(dependencies, {
      kind: "mcp",
      provider: "claude",
      cwd: workspaceDirectory,
      workspaceId: "ws-context",
      title: "child agent",
      background: true,
      notifyOnFinish: false,
    });
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        writableProjectDirectories: [root, join(root, "../facade")],
        systemPrompt: expect.stringContaining("General knowledge directories"),
      }),
      undefined,
      expect.objectContaining({ workspaceId: "ws-context" }),
    );
    expect(createAgent).toHaveBeenCalledWith(
      expect.objectContaining({
        systemPrompt: expect.stringContaining("Project ID: prj_context"),
      }),
      undefined,
      expect.anything(),
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("create requests cloud knowledge authorization in the new Agent conversation", async () => {
  const paseoHome = mkdtempSync(join(tmpdir(), "paseo-create-cloud-auth-"));
  const snapshot = {
    id: "agent-cloud-auth",
    provider: "claude",
    cwd: paseoHome,
    runtimeInfo: null,
  } as ManagedAgent;
  const requestFrameworkPermission = vi.fn(async () => "framework-auth");
  const source = "https://bytedance.larkoffice.com/wiki/private";
  const cloudDocumentCacheService = new CloudDocumentCacheService({
    paseoHome,
    logger: createTestLogger(),
    reader: {
      fetch: vi.fn(async () => {
        throw new CloudDocumentAuthenticationError({
          kind: "authentication_required",
          source,
          message: "需要登录飞书",
          loginUrl: "https://login.example.com",
          authCommand: "bytedcli insearch login",
        });
      }),
    },
  });
  const dependencies: Parameters<typeof createAgentCommand>[0] = {
    agentManager: {
      createAgent: vi.fn(async () => snapshot),
      requestFrameworkPermission,
    } as unknown as Parameters<typeof createAgentCommand>[0]["agentManager"],
    agentStorage: {} as Parameters<typeof createAgentCommand>[0]["agentStorage"],
    logger: createTestLogger(),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    paseoHome,
    cloudDocumentCacheService,
    readGlobalKnowledge: () => ({
      standards: [{ type: "cloud-document", source }],
    }),
  };
  try {
    await createAgentCommand(dependencies, {
      kind: "mcp",
      provider: "claude",
      cwd: paseoHome,
      workspaceId: "ws-cloud-auth",
      title: "cloud auth",
      background: true,
      notifyOnFinish: false,
    });
    expect(requestFrameworkPermission).toHaveBeenCalledWith(
      "agent-cloud-auth",
      expect.objectContaining({
        request: expect.objectContaining({
          title: "云文档需要登录授权",
          metadata: expect.objectContaining({
            permissionType: "cloud-knowledge-auth",
            source,
          }),
        }),
      }),
    );
  } finally {
    rmSync(paseoHome, { recursive: true, force: true });
  }
});
test("mcp create uses workspaceTitle only when provisioning a workspace", async () => {
  const snapshot = {
    id: "agent-1",
    provider: "claude",
    cwd: "/tmp/paseo-create-test",
    runtimeInfo: null,
  } as ManagedAgent;
  const createAgent = vi.fn(async () => snapshot);
  const tryRunOutOfBand = vi.fn(() => true);
  const ensureWorkspaceForCreate = vi.fn(async () => "ws-created-from-title");
  const dependencies: Parameters<typeof createAgentCommand>[0] = {
    agentManager: {
      createAgent,
      getAgent: vi.fn(() => snapshot),
      tryRunOutOfBand,
    } as unknown as Parameters<typeof createAgentCommand>[0]["agentManager"],
    agentStorage: {} as Parameters<typeof createAgentCommand>[0]["agentStorage"],
    logger: createTestLogger(),
    providerSnapshotManager: createProviderSnapshotManagerStub().manager,
    ensureWorkspaceForCreate,
  };
  await createAgentCommand(dependencies, {
    kind: "mcp",
    provider: "claude",
    cwd: "/tmp/paseo-create-test",
    projectId: "prj_lark_target",
    title: "Topic title",
    workspaceTitle: "Workspace from Lark topic",
    initialPrompt: "Message from Lark user Alice in chat oc_1 (Topic title):\n\nReal prompt",
    background: true,
    notifyOnFinish: false,
    promptFailure: "throw",
  });
  expect(ensureWorkspaceForCreate).toHaveBeenCalledWith(
    "/tmp/paseo-create-test",
    {
      prompt: "Workspace from Lark topic",
    },
    expect.objectContaining({ background: true, projectId: "prj_lark_target" }),
  );
  expect(tryRunOutOfBand).toHaveBeenCalledWith(
    "agent-1",
    "Message from Lark user Alice in chat oc_1 (Topic title):\n\nReal prompt",
    { clientMessageId: undefined },
    undefined,
  );
});
