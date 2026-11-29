import { describe, expect, it, vi } from "vitest";

import { createProjectNetworkIsolationAdapter } from "./project-network-platform.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import {
  LinuxProjectNetworkIsolationAdapter,
  parseLinuxProjectNetworkHelperStatus,
} from "./linux-project-network-isolation-adapter.js";

describe("LinuxProjectNetworkIsolationAdapter", () => {
  it("activates the privileged project proxy helper after every process path is wired", async () => {
    const adapter = new LinuxProjectNetworkIsolationAdapter({
      platform: "linux",
      externalProxyAvailable: true,
      helperPath: "/opt/Paseo/resources/network-helper/paseo-network-helper",
      resolveHelper: async (options) => ({
        path: options?.helperPath ?? null,
        ready: true,
        reason: "",
      }),
    });

    await expect(adapter.status("project-a")).resolves.toBe("active");
  });

  it("stays unavailable on non-Debian Linux hosts", async () => {
    const adapter = new LinuxProjectNetworkIsolationAdapter({
      platform: "linux",
      externalProxyAvailable: false,
      helperPath: "/opt/Paseo/resources/network-helper/paseo-network-helper",
      resolveHelper: async (options) => ({
        path: options?.helperPath ?? null,
        ready: true,
        reason: "",
      }),
    });

    await expect(adapter.status("project-a")).resolves.toBe("unavailable");
  });

  it("accepts only a privileged helper that explicitly reports strict readiness", async () => {
    expect(
      parseLinuxProjectNetworkHelperStatus(
        JSON.stringify({
          version: "2",
          capability: "project_proxy",
          privilege_active: true,
          strict_ready: true,
        }),
      ),
    ).toEqual({
      version: "2",
      capability: "project_proxy",
      privilegeActive: true,
      strictReady: true,
    });
  });

  it("stays unavailable on non-Linux hosts and malformed helper responses", async () => {
    const adapter = new LinuxProjectNetworkIsolationAdapter({
      platform: "darwin",
      helperPath: "/missing",
      resolveHelper: async () => {
        throw new Error("not json");
      },
    });

    await expect(adapter.status("project-a")).resolves.toBe("unavailable");
    expect(() => parseLinuxProjectNetworkHelperStatus("not json")).toThrow(
      "Invalid Linux network helper status",
    );
  });

  it("starts the proxy and returns helper launch environment", async () => {
    const adapter = new LinuxProjectNetworkIsolationAdapter({
      platform: "linux",
      externalProxyAvailable: true,
      helperPath: "/opt/Paseo/helper",
      resolveHelper: async (options) => ({
        path: options?.helperPath ?? null,
        ready: true,
        reason: "",
      }),
      proxyServer: {
        start: async () => ({ host: "0.0.0.0", port: 43123 }),
      },
      credentials: {
        issue: () => ({
          token: "token-value-0123456789",
          expiresAt: Date.now() + 60_000,
        }),
      },
    });

    await expect(
      adapter.prepare({
        projectId: "project-a",
        workspaceId: "workspace-a",
        source: "agent_process",
      }),
    ).resolves.toEqual({
      PASEO_PROJECT_NETWORK_ISOLATION: "1",
      PASEO_LINUX_NETWORK_HELPER_PATH: "/opt/Paseo/helper",
      PASEO_PROJECT_PROXY_PORT: "43123",
      PASEO_PROJECT_PROXY_TOKEN: "token-value-0123456789",
    });
  });

  it("discovers an installed helper without reconstructing the adapter", async () => {
    let installed = false;
    const resolveHelper = vi.fn(async () => ({
      path: installed ? "/usr/local/libexec/paseo/paseo-network-helper" : null,
      ready: installed,
      reason: installed ? "" : "未安装",
    }));
    const adapter = new LinuxProjectNetworkIsolationAdapter({
      platform: "linux",
      externalProxyAvailable: true,
      resolveHelper,
    });
    await expect(adapter.status("project-a")).resolves.toBe("unavailable");
    installed = true;
    await expect(adapter.status("project-a")).resolves.toBe("active");
    expect(resolveHelper).toHaveBeenCalledTimes(2);
  });

  it("provisions the Host HTTPS trust bundle for Linux managed processes", async () => {
    const credentials = new ProjectEgressProxyCredentials();
    const bundlePath = "/srv/paseo/project-mitm-ca/ca-bundle.pem";
    const adapter = createProjectNetworkIsolationAdapter({
      platform: "linux",
      externalProxyAvailable: true,
      httpsInspectionTrust: { certPath: "/srv/paseo/project-mitm-ca/ca.pem", bundlePath },
      resolveHelper: async () => ({ path: "/srv/paseo/helper", ready: true, reason: "" }),
      proxyServer: { start: async () => ({ host: "127.0.0.1", port: 43123 }) },
      credentials,
    });

    const env = await adapter.prepare({
      projectId: "project-a",
      workspaceId: "workspace-a",
      source: "agent_process",
    });
    expect(env).toMatchObject({
      CURL_CA_BUNDLE: bundlePath,
      SSL_CERT_FILE: bundlePath,
      NODE_EXTRA_CA_CERTS: bundlePath,
      NODE_USE_ENV_PROXY: "1",
    });
    expect(credentials.resolve(env.PASEO_PROJECT_PROXY_TOKEN!)).toEqual({
      workspaceId: "workspace-a",
      source: "agent_process",
      trustsHttpsInspectionCa: true,
    });
  });

  it("revalidates readiness before issuing credentials or starting the proxy", async () => {
    const start = vi.fn(async () => ({ host: "0.0.0.0", port: 43123 }));
    const issue = vi.fn(() => ({
      token: "token-value-0123456789",
      expiresAt: Date.now() + 60_000,
    }));
    let ready = true;
    const adapter = new LinuxProjectNetworkIsolationAdapter({
      platform: "linux",
      externalProxyAvailable: true,
      helperPath: "/srv/paseo/helper",
      resolveHelper: async () => ({ path: "/srv/paseo/helper", ready, reason: "权限不安全" }),
      proxyServer: { start },
      credentials: { issue },
    });
    await expect(adapter.status("project-a")).resolves.toBe("active");
    ready = false;
    await expect(
      adapter.prepare({ projectId: "project-a", source: "agent_process" }),
    ).rejects.toThrow("权限不安全");
    expect(start).not.toHaveBeenCalled();
    expect(issue).not.toHaveBeenCalled();
  });
});
