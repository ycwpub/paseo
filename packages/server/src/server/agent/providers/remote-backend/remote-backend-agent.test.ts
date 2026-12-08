import { describe, expect, test } from "vitest";

import { RemoteBackendAgentClient } from "./remote-backend-agent.js";
import { REMOTE_BACKEND_PROVIDER_IDS } from "./remote-backend-agent.js";

describe("RemoteBackendAgentClient 薄壳", () => {
  test("isAvailable 恒 false", async () => {
    const client = new RemoteBackendAgentClient({ provider: "mira" });
    await expect(client.isAvailable()).resolves.toBe(false);
  });

  test("fetchCatalog 空、listImportableSessions 空", async () => {
    const client = new RemoteBackendAgentClient({ provider: "riff" });
    await expect(client.fetchCatalog()).resolves.toEqual({ models: [], modes: [] });
    await expect(client.listImportableSessions()).resolves.toEqual([]);
  });

  test("getDiagnostic 说明需远端服务契约", async () => {
    const client = new RemoteBackendAgentClient({ provider: "remote-runner" });
    const { diagnostic } = await client.getDiagnostic();
    expect(diagnostic).toContain("需远端服务契约");
  });

  test("run 抛「未接线远端端点」", async () => {
    const client = new RemoteBackendAgentClient({ provider: "mira" });
    const session = await client.createSession({ provider: "mira", cwd: "/tmp" });
    await expect(session.run("hi")).rejects.toThrow("未接线远端端点");
  });

  test("session 的 modes/permissions/persistence 面为空", async () => {
    const client = new RemoteBackendAgentClient({ provider: "mira" });
    const session = await client.createSession({ provider: "mira", cwd: "/tmp" });
    await expect(session.getAvailableModes()).resolves.toEqual([]);
    await expect(session.getCurrentMode()).resolves.toBeNull();
    expect(session.getPendingPermissions()).toEqual([]);
    expect(session.describePersistence()).toBeNull();
  });
});

describe("REMOTE_BACKEND_PROVIDER_IDS", () => {
  test("覆盖 mira/riff/remote-runner 三个 ID", () => {
    expect(REMOTE_BACKEND_PROVIDER_IDS).toEqual(new Set(["mira", "riff", "remote-runner"]));
  });
});
