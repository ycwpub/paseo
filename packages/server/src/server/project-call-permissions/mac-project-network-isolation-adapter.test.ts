import { describe, expect, it, vi } from "vitest";
import { MacProjectNetworkIsolationAdapter } from "./mac-project-network-isolation-adapter.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";

describe("macOS Project isolation adapter", () => {
  it("issues a Project credential only after the sandbox self-check succeeds", async () => {
    const credentials = new ProjectEgressProxyCredentials();
    const adapter = new MacProjectNetworkIsolationAdapter({
      platform: "darwin",
      externalProxyAvailable: true,
      inspect: async () => ({ available: true, reason: "" }),
      proxyServer: { start: async () => ({ host: "127.0.0.1", port: 43123 }) },
      credentials,
    });
    expect(await adapter.status("project-a")).toBe("active");
    const env = await adapter.prepare({ projectId: "project-a", source: "agent_process" });
    expect(env.PASEO_PROJECT_PROXY_PORT).toBe("43123");
    expect(env.PASEO_PROJECT_NETWORK_ISOLATION).toBe("1");
    expect(credentials.resolve(env.PASEO_PROJECT_PROXY_TOKEN!)).toEqual({
      projectId: "project-a",
      source: "agent_process",
    });
    expect(env).not.toHaveProperty("PASEO_LINUX_NETWORK_HELPER_PATH");
  });

  it("rechecks before launch and never starts the proxy after a failed self-check", async () => {
    const start = vi.fn();
    const adapter = new MacProjectNetworkIsolationAdapter({
      platform: "darwin",
      externalProxyAvailable: true,
      inspect: async () => ({ available: false, reason: "sandbox unavailable" }),
      proxyServer: { start },
      credentials: new ProjectEgressProxyCredentials(),
    });
    expect(await adapter.status("project-a")).toBe("unavailable");
    await expect(adapter.prepare({ projectId: "project-a", source: "workflow" })).rejects.toThrow(
      "sandbox unavailable",
    );
    expect(start).not.toHaveBeenCalled();
  });
});
