import { expect, test, vi } from "vitest";
import { ProjectBrowserProxyLeases } from "./project-browser-proxy-leases.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";

test("a browser lease is assigned to the daemon-resolved workspace and revoked on disconnect", async () => {
  const first = {};
  const other = {};
  const closeConnections = vi.fn();
  const credentials = {
    issue: vi.fn(() => ({ token: "test-credential", expiresAt: Date.now() + 60_000 })),
    remainingTtlMs: vi.fn(() => 60_000),
    revoke: vi.fn(),
  };
  const leases = new ProjectBrowserProxyLeases({
    credentials,
    proxy: { start: async () => ({ host: "127.0.0.1", port: 12345 }), closeConnections },
    getWorkspace: async (id) =>
      id === "active" ? { projectId: "project-1" } : { projectId: "project-1", archivedAt: "date" },
    publicCaPem: "host-ca",
  });
  await expect(leases.open(first, "archived")).rejects.toThrow(/Workspace/);
  expect(credentials.issue).not.toHaveBeenCalled();

  const lease = await leases.open(first, "active");
  expect(leases.hasWorkspace("active")).toBe(true);
  expect(leases.hasWorkspace("other")).toBe(false);
  expect(lease).toEqual({
    projectId: "project-1",
    port: 12345,
    token: "test-credential",
    caPem: "host-ca",
  });
  expect(credentials.issue).toHaveBeenCalledWith({
    workspaceId: "active",
    source: "paseo_browser",
    trustsHttpsInspectionCa: true,
  });
  expect(leases.release(other, lease.token)).toBe(false);
  leases.close(first);
  expect(leases.hasWorkspace("active")).toBe(false);
  expect(credentials.revoke).toHaveBeenCalledWith(lease.token);
  expect(closeConnections).toHaveBeenCalledWith(lease.token);
  expect(leases.release(first, lease.token)).toBe(false);
});

test("disconnecting while the proxy starts prevents lease creation", async () => {
  let startProxy!: (address: { host: string; port: number }) => void;
  const proxyReady = new Promise<{ host: string; port: number }>((resolve) => {
    startProxy = resolve;
  });
  const owner = {};
  const issue = vi.fn();
  const leases = new ProjectBrowserProxyLeases({
    credentials: { issue, remainingTtlMs: vi.fn(), revoke: vi.fn() },
    proxy: { start: () => proxyReady, closeConnections: vi.fn() },
    getWorkspace: async () => ({ projectId: "project-1" }),
  });
  const opening = leases.open(owner, "active");
  leases.close(owner);
  startProxy({ host: "127.0.0.1", port: 12345 });
  await expect(opening).rejects.toThrow(/disconnected/);
  expect(issue).not.toHaveBeenCalled();
});

test("expiry revokes existing tunnels and notifies the browser connection", async () => {
  vi.useFakeTimers();
  try {
    const credentials = new ProjectEgressProxyCredentials({ ttlMs: 100 });
    const closeConnections = vi.fn();
    const disconnected = vi.fn();
    const leases = new ProjectBrowserProxyLeases({
      credentials,
      proxy: { start: async () => ({ host: "127.0.0.1", port: 12345 }), closeConnections },
      getWorkspace: async () => ({ projectId: "project-1" }),
    });
    const { token } = await leases.open({}, "active", disconnected);
    await vi.advanceTimersByTimeAsync(80);
    expect(credentials.resolve(token)).not.toBeNull();
    await vi.advanceTimersByTimeAsync(25);
    expect(closeConnections).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(75);
    expect(closeConnections).toHaveBeenCalledWith(token);
    expect(disconnected).toHaveBeenCalledOnce();
    expect(credentials.resolve(token)).toBeNull();
  } finally {
    vi.useRealTimers();
  }
});

test("archiving a workspace closes only its leases and rechecks pending opens", async () => {
  let archived = false;
  const closeConnections = vi.fn();
  const disconnected = vi.fn();
  const credentials = new ProjectEgressProxyCredentials();
  const leases = new ProjectBrowserProxyLeases({
    credentials,
    proxy: { start: async () => ({ host: "127.0.0.1", port: 12345 }), closeConnections },
    getWorkspace: async (id) => (id === "archived" && archived ? null : { projectId: "project-1" }),
  });
  const owner = {};
  const { token } = await leases.open(owner, "archived", disconnected);
  const other = await leases.open(owner, "active");
  const opening = leases.open({}, "archived");
  archived = true;
  leases.revokeWorkspace("archived");
  await expect(opening).rejects.toThrow(/Workspace/);
  expect(disconnected).toHaveBeenCalledOnce();
  expect(closeConnections).toHaveBeenCalledExactlyOnceWith(token);
  expect(credentials.resolve(token)).toBeNull();
  expect(credentials.resolve(other.token)).not.toBeNull();
  leases.close(owner);
});
