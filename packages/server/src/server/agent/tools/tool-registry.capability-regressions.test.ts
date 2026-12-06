import pino from "pino";
import { expect, test } from "vitest";
import type { AgentManager } from "../agent-manager.js";
import type { AgentStorage } from "../agent-storage.js";
import type { ProviderSnapshotManager } from "../provider-snapshot-manager.js";
import { createStub } from "../../test-utils/class-mocks.js";
import { createPaseoToolCatalog } from "./paseo-tools.js";

test("declares scope and permission for bash schedules, workflows and plugin projects", () => {
  const catalog = createPaseoToolCatalog({
    callerAgentId: "agent-1",
    agentManager: createStub<AgentManager>({ getPluginTools: () => [] }),
    agentStorage: createStub<AgentStorage>({}),
    providerSnapshotManager: createStub<ProviderSnapshotManager>({}),
    logger: pino({ level: "silent" }),
  });
  expect(catalog.getTool("create_bash_schedule")).toMatchObject({
    group: "schedules",
    scope: "both",
    permission: "automation.manage",
  });
  expect(catalog.getTool("run_workflow")).toMatchObject({
    group: "orchestration",
    scope: "both",
    permission: "automation.manage",
  });
  expect(catalog.getTool("get_plugin_project")).toMatchObject({
    group: "orchestration",
    scope: "agent",
    permission: "workspace.read",
  });
});
