import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { MutableDaemonConfigSchema } from "@getpaseo/protocol/messages";
import { ProjectNetworkEnforcer } from "./project-network-enforcer.js";

it("retains a requested proxy after failed macOS detection so new tasks fail closed", async () => {
  const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-mac-network-config-"));
  try {
    const store = new DaemonConfigStore(
      paseoHome,
      { mcp: { injectIntoAgents: false }, externalProxy: { enabled: true } },
      undefined,
      {
        externalProxyAvailable: false,
        retainExternalProxyOnUnavailable: true,
        reloadSource: {
          resolve: () => ({
            mutable: MutableDaemonConfigSchema.parse({
              mcp: { injectIntoAgents: false },
              externalProxy: { enabled: true },
            }),
            overrideControlledPaths: [],
          }),
        },
      },
    );
    expect(store.get().externalProxy.enabled).toBe(true);
    store.reload();
    expect(store.get().externalProxy.enabled).toBe(true);
    const enforcer = new ProjectNetworkEnforcer({
      paseoHome,
      workspaceRegistry: { get: async () => ({ projectId: "project-a" }) },
      projectRegistry: { get: async () => ({ projectId: "project-a", rootPath: null }) },
      isExternalProxyEnabled: () => store.get().externalProxy.enabled,
    });
    await expect(
      enforcer.prepareExecutionEnvironment("workspace-a", "agent_process"),
    ).rejects.toMatchObject({
      code: "PROJECT_STRICT_NETWORK_UNAVAILABLE",
    });
    expect(() => store.patch({ externalProxy: { enabled: true } })).toThrow();
    expect(store.patch({ externalProxy: { enabled: false } }).externalProxy.enabled).toBe(false);
  } finally {
    rmSync(paseoHome, { recursive: true, force: true });
  }
});
