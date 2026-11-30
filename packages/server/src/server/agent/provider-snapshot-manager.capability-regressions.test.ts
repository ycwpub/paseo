import { describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../../test-utils/test-logger.js";
import type { AgentModelDefinition, FetchCatalogOptions } from "./agent-sdk-types.js";
import { ProviderSnapshotManager } from "./provider-snapshot-manager.js";

const TEST_CAPABILITIES = {
  supportsStreaming: false,
  supportsSessionPersistence: false,
  supportsDynamicModes: false,
  supportsMcpServers: false,
  supportsReasoningStream: false,
  supportsToolInvocations: false,
} as const;
const CATALOG_TTL_MS = 5 * 60_000;

describe("ProviderSnapshotManager catalog expiration", () => {
  function setup() {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-24T00:00:00Z"));
    const model = (id: string): AgentModelDefinition => ({
      provider: "codex",
      id,
      label: id,
    });
    const fetchCatalog = vi.fn(async (_options: FetchCatalogOptions) => ({
      models: [model("old-model")],
      modes: [{ id: "auto-review", label: "Auto review" }],
    }));
    const isAvailable = vi.fn(async () => true);
    const manager = new ProviderSnapshotManager({
      logger: createTestLogger(),
      providerOverrides: Object.fromEntries(
        ["claude", "opencode", "copilot", "pi", "omp"].map((id) => [id, { enabled: false }]),
      ),
      extraClients: {
        codex: {
          provider: "codex",
          capabilities: TEST_CAPABILITIES,
          createSession: vi.fn(),
          resumeSession: vi.fn(),
          fetchCatalog,
          isAvailable,
        },
      },
    });
    const read = (cwd?: string) => manager.getProvider({ provider: "codex", cwd, wait: true });
    return {
      manager,
      fetchCatalog,
      isAvailable,
      model,
      read,
      cleanup() {
        manager.destroy();
        vi.useRealTimers();
      },
    };
  }

  test("keeps a catalog until the TTL boundary, then bypasses the provider cache", async () => {
    const t = setup();
    try {
      const first = await t.read();
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS - 1);
      expect(await t.read()).toEqual(first);
      expect(t.fetchCatalog).toHaveBeenCalledTimes(1);
      t.fetchCatalog.mockResolvedValue({
        models: [t.model("ferry-gpt-6-2-sol")],
        modes: [],
      });
      vi.setSystemTime(Date.now() + 1);
      expect((await t.read()).models?.[0]?.id).toBe("ferry-gpt-6-2-sol");
      expect(t.fetchCatalog).toHaveBeenLastCalledWith(
        { scope: "global", force: true },
        expect.anything(),
      );
      expect(t.fetchCatalog).toHaveBeenCalledTimes(2);
    } finally {
      t.cleanup();
    }
  });

  test("returns the old catalog during a background refresh and deduplicates concurrent readers", async () => {
    const t = setup();
    try {
      const first = await t.read("/repo-a");
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS);
      let finish!: (value: Awaited<ReturnType<typeof t.fetchCatalog>>) => void;
      t.fetchCatalog.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            finish = resolve;
          }),
      );
      const snapshot = t.manager.getSnapshot("/repo-a").find((entry) => entry.provider === "codex");
      expect(snapshot).toEqual(first);
      const reads = [t.read("/repo-a"), t.read("/repo-a")];
      await vi.waitFor(() => expect(t.fetchCatalog).toHaveBeenCalledTimes(2));
      finish({ models: [t.model("new-model")], modes: [] });
      expect((await Promise.all(reads)).map((entry) => entry.models?.[0]?.id)).toEqual([
        "new-model",
        "new-model",
      ]);
      expect(t.fetchCatalog).toHaveBeenCalledTimes(2);
      expect(t.fetchCatalog).toHaveBeenLastCalledWith(
        { scope: "workspace", cwd: "/repo-a", force: true },
        expect.anything(),
      );
    } finally {
      t.cleanup();
    }
  });

  test("expires global and workspace catalogs independently", async () => {
    const t = setup();
    try {
      await t.read();
      vi.setSystemTime(Date.now() + 60_000);
      const workspace = await t.read("/repo-a");
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS - 60_000);
      await t.read();
      expect(await t.read("/repo-a")).toEqual(workspace);
      expect(t.fetchCatalog).toHaveBeenCalledTimes(3);
      expect(t.fetchCatalog).toHaveBeenLastCalledWith(
        { scope: "global", force: true },
        expect.anything(),
      );
    } finally {
      t.cleanup();
    }
  });

  test.each(["error", "unavailable"] as const)(
    "preserves a successful catalog after refresh %s and retries after backoff",
    async (failure) => {
      const t = setup();
      try {
        const first = await t.read();
        vi.setSystemTime(Date.now() + CATALOG_TTL_MS);
        if (failure === "error") t.fetchCatalog.mockRejectedValueOnce(new Error("offline"));
        else t.isAvailable.mockResolvedValueOnce(false);
        expect(await t.read()).toEqual(first);
        const calls = t.isAvailable.mock.calls.length;
        vi.setSystemTime(Date.now() + CATALOG_TTL_MS - 1);
        expect(await t.read()).toEqual(first);
        expect(t.isAvailable).toHaveBeenCalledTimes(calls);
        t.fetchCatalog.mockResolvedValue({
          models: [t.model("recovered-model")],
          modes: [],
        });
        vi.setSystemTime(Date.now() + 1);
        expect((await t.read()).models?.[0]?.id).toBe("recovered-model");
        expect(t.isAvailable).toHaveBeenCalledTimes(calls + 1);
      } finally {
        t.cleanup();
      }
    },
  );

  test("retries an initially unavailable provider after five minutes", async () => {
    const t = setup();
    try {
      t.isAvailable.mockResolvedValueOnce(false);
      expect((await t.read()).status).toBe("unavailable");
      await t.read();
      expect(t.isAvailable).toHaveBeenCalledTimes(1);
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS);
      expect((await t.read()).status).toBe("ready");
      expect(t.isAvailable).toHaveBeenCalledTimes(2);
    } finally {
      t.cleanup();
    }
  });

  test("an explicit refresh bypasses retry backoff", async () => {
    const t = setup();
    try {
      await t.read();
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS);
      t.fetchCatalog.mockRejectedValueOnce(new Error("offline"));
      await t.read();
      t.fetchCatalog.mockResolvedValue({
        models: [t.model("forced-model")],
        modes: [],
      });
      await t.manager.refreshSettingsSnapshot({ providers: ["codex"] });
      expect((await t.read()).models?.[0]?.id).toBe("forced-model");
      expect(t.fetchCatalog).toHaveBeenCalledTimes(3);
    } finally {
      t.cleanup();
    }
  });

  test.each(["global", "workspace"] as const)(
    "preserves the previous ready catalog when an explicit %s refresh fails",
    async (scope) => {
      const t = setup();
      const cwd = scope === "workspace" ? "/repo-a" : undefined;
      try {
        const first = await t.read(cwd);
        t.fetchCatalog.mockRejectedValueOnce(new Error("offline"));
        if (cwd) await t.manager.refreshSnapshotForCwd({ cwd, providers: ["codex"] });
        else await t.manager.refreshSettingsSnapshot({ providers: ["codex"] });
        expect(await t.read(cwd)).toEqual(first);
        expect(t.fetchCatalog).toHaveBeenCalledTimes(2);
      } finally {
        t.cleanup();
      }
    },
  );

  test.each(["global", "workspace"] as const)(
    "inherits the ready fallback when overlapping explicit %s refreshes fail",
    async (scope) => {
      const t = setup();
      const cwd = scope === "workspace" ? "/repo-a" : undefined;
      const refresh = () =>
        cwd
          ? t.manager.refreshSnapshotForCwd({ cwd, providers: ["codex"] })
          : t.manager.refreshSettingsSnapshot({ providers: ["codex"] });
      try {
        const first = await t.read(cwd);
        let finish!: (value: Awaited<ReturnType<typeof t.fetchCatalog>>) => void;
        t.fetchCatalog.mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = resolve;
            }),
        );
        const firstRefresh = refresh();
        await vi.waitFor(() => expect(t.fetchCatalog).toHaveBeenCalledTimes(2));
        t.fetchCatalog.mockRejectedValueOnce(new Error("second refresh offline"));
        await refresh();
        finish({ models: [t.model("superseded-model")], modes: [] });
        await firstRefresh;
        expect(await t.read(cwd)).toEqual(first);
        expect(t.fetchCatalog).toHaveBeenCalledTimes(3);
      } finally {
        t.cleanup();
      }
    },
  );

  test("restores retry backoff when a staged config change rolls back", async () => {
    const t = setup();
    try {
      const first = await t.read();
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS);
      t.fetchCatalog.mockRejectedValueOnce(new Error("offline"));
      await t.read();
      const staged = t.manager.stageMutableProviderConfig({
        codex: { enabled: true },
      });
      staged.rollback();
      expect(await t.read()).toEqual(first);
      expect(t.fetchCatalog).toHaveBeenCalledTimes(2);
      vi.setSystemTime(Date.now() + CATALOG_TTL_MS);
      await t.read();
      expect(t.fetchCatalog).toHaveBeenCalledTimes(3);
    } finally {
      t.cleanup();
    }
  });
});
