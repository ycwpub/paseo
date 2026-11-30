import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { DaemonConfigStore } from "../daemon-config-store.js";
import { loadPersistedConfig, type PersistedConfig } from "../persisted-config.js";
import { attachMutableProviderConfigOwner } from "./mutable-provider-config-owner.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

const tempDirs: string[] = [];
const CONTROLLED_PROVIDERS = {
  claude: { enabled: false },
  codex: { enabled: true },
  copilot: { enabled: false },
  omp: { enabled: false },
  opencode: { enabled: false },
  pi: { enabled: false },
} as const;

afterEach(() => {
  for (const tempDir of tempDirs.splice(0)) rmSync(tempDir, { recursive: true, force: true });
});

test("removes TRAE CLI without breaking other custom providers", () => {
  const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-provider-config-owner-"));
  tempDirs.push(paseoHome);
  const providers = {
    ...CONTROLLED_PROVIDERS,
    traecli: {
      extends: "acp",
      label: "TRAE CLI",
      description: "ByteDance TRAE compatibility provider",
      command: ["traecli", "acp", "serve"],
    },
    "aiden-codex": {
      extends: "codex",
      label: "Aiden Codex",
      command: ["aiden-codex"],
    },
  } as const;
  const persisted = {
    version: 1,
    agents: { providers },
  } satisfies PersistedConfig;
  writeFileSync(
    path.join(paseoHome, "config.json"),
    `${JSON.stringify(persisted, null, 2)}\n`,
    "utf-8",
  );
  const store = new DaemonConfigStore(
    paseoHome,
    {
      relay: { enabled: false },
      mcp: { enabled: true, injectIntoAgents: false },
      browserTools: { enabled: false },
      providers,
      metadataGeneration: { providers: [] },
      autoArchiveAfterMerge: false,
      enableTerminalAgentHooks: false,
      appendSystemPrompt: "",
    },
    undefined,
    {
      startupPersisted: persisted,
    },
  );
  const manager = new ProviderSnapshotManager({
    logger: createTestLogger(),
    providerOverrides: providers,
  });
  let agentManagerState = manager.getAgentManagerProviderState();
  const unsubscribe = attachMutableProviderConfigOwner({
    store,
    providerSnapshotManager: manager,
    updateProviderRegistry: (state) => {
      agentManagerState = state;
    },
  });

  try {
    expect(manager.hasProvider("traecli")).toBe(true);
    expect(manager.getProviderLabel("traecli")).toBe("TRAE CLI");
    expect(agentManagerState.providerDefinitions.traecli).toMatchObject({ enabled: true });

    expect(() => store.patch({ removeProviders: ["traecli"] })).not.toThrow();
    expect(manager.hasProvider("traecli")).toBe(false);
    expect(manager.hasProvider("aiden-codex")).toBe(true);
    expect(agentManagerState.providerDefinitions.traecli).toBeUndefined();
    expect(agentManagerState.providerDefinitions["aiden-codex"]).toMatchObject({ enabled: true });

    const savedProviders = loadPersistedConfig(paseoHome).agents?.providers;
    expect(savedProviders?.traecli).toBeUndefined();
    expect(savedProviders?.["aiden-codex"]).toEqual(providers["aiden-codex"]);
  } finally {
    unsubscribe();
    manager.destroy();
  }
});
