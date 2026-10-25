import { expect, it, vi } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { WorkflowService } from "../workflow/service.js";
import { ProjectNetworkEnforcer } from "./project-network-enforcer.js";
import { WorkflowSession } from "../session/workflow/workflow-session.js";

it("requires Project identity while proxy is enabled and preserves it across workflow RPC", async () => {
  const home = await mkdtemp(join(tmpdir(), "paseo-mac-workflow-"));
  const prepare = vi.fn(async () => ({
    PASEO_PROJECT_NETWORK_ISOLATION: "1",
    PASEO_PROJECT_PROXY_PORT: "1",
    PASEO_PROJECT_PROXY_TOKEN: "abcdefghijklmnop",
  }));
  const enforcer = new ProjectNetworkEnforcer({
    paseoHome: home,
    isExternalProxyEnabled: () => true,
    workspaceRegistry: { get: async () => ({ projectId: "project-a" }) },
    projectRegistry: { get: async () => ({ projectId: "project-a", rootPath: null }) },
    adapter: { status: async () => "active", prepare },
  });
  const service = new WorkflowService({
    paseoHome: home,
    logger: createTestLogger(),
    projectNetworkEnforcer: enforcer,
    agentManager: {} as never,
    createAgent: vi.fn() as never,
    createDirectoryWorkspace: vi.fn(),
    createPaseoWorktreeWorkspace: vi.fn(),
    archiveWorkspace: vi.fn(),
  });
  try {
    await service.start();
    const script = await service.saveScript({
      fileName: "network",
      script: {
        apiVersion: "paseo.sh/workflow/v1",
        kind: "Workflow",
        version: 1,
        name: "network",
        steps: [{ id: "run", name: "run", type: "bash", initialCommand: "output='{\"data\":{}}'" }],
      },
    });
    await expect(
      service.runScript({ scriptPath: script.path, inputPayload: "{}" }),
    ).rejects.toThrow("Workspace 或 Project");
    expect(prepare).not.toHaveBeenCalled();
    const run = vi.spyOn(service, "runScript");
    const session = new WorkflowSession({
      host: { emit: vi.fn() },
      workflowService: service,
      logger: createTestLogger(),
    });
    await session.handleRunRequest({
      type: "workflow/run",
      requestId: "req",
      scriptPath: script.path,
      inputPayload: "{}",
      workspaceId: "workspace-a",
    });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ workspaceId: "workspace-a" }));
    expect(prepare).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceId: "workspace-a", source: "workflow_process" }),
    );
    const result = await run.mock.results[0]!.value;
    await service.waitForRun(result.id);
  } finally {
    await service.stop();
    await rm(home, { recursive: true, force: true });
  }
});
