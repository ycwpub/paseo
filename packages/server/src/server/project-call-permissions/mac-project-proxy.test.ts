import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { execCommand } from "../../utils/spawn.js";
import { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import { MacProjectNetworkIsolationAdapter } from "./mac-project-network-isolation-adapter.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";

describe.skipIf(process.platform !== "darwin")("macOS sandbox with the Project proxy", () => {
  it("applies real HTTP policy, authenticates curl, and persists allow/deny audit records", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-mac-proxy-"));
    const auditStore = new ProjectCallAuditStore({ directory: paseoHome });
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: { get: async () => ({ projectId: "project-a" }) },
      projectRegistry: { get: async () => ({ projectId: "project-a", rootPath: null }) },
      isExternalProxyEnabled: () => true,
      getGlobalExternalProxyPolicy: () => ({
        enabled: true,
        rules: [
          {
            id: "allow-example",
            action: "allow",
            hosts: [{ type: "exact", value: "example.test" }],
          },
          { id: "deny-private", action: "deny", path: { type: "exact", value: "/private" } },
        ],
      }),
      auditStore,
    });
    let forwarded = 0;
    const credentials = new ProjectEgressProxyCredentials();
    const proxy = new ProjectEgressProxyServer({
      host: "127.0.0.1",
      authorizer,
      credentials,
      fetchImplementation: async () => {
        forwarded++;
        return new Response("proxied");
      },
    });
    try {
      const adapter = new MacProjectNetworkIsolationAdapter({
        externalProxyAvailable: true,
        proxyServer: proxy,
        credentials,
      });
      const env = await adapter.prepare({ projectId: "project-a", source: "agent_process" });
      const request = (url: string) =>
        execCommand(
          "/usr/bin/curl",
          ["--silent", "--show-error", "--max-time", "3", "--write-out", "\n%{http_code}", url],
          {
            envOverlay: env,
            timeout: 5000,
          },
        );
      expect((await request("http://example.test/allowed")).stdout).toBe("proxied\n200");
      expect((await request("http://example.test/private")).stdout).toMatch(/\n403$/u);
      expect(forwarded).toBe(1);
      const records = await auditStore.list({ projectId: "project-a" });
      expect(records.map((record) => record.allowed)).toEqual([true, false]);
      expect(records.map((record) => record.source)).toEqual(["agent_process", "agent_process"]);
      const address = await proxy.start();
      const missingAuth = await execCommand(
        "/usr/bin/curl",
        [
          "--silent",
          "--max-time",
          "3",
          "--proxy",
          `http://127.0.0.1:${address.port}`,
          "--write-out",
          "\n%{http_code}",
          "http://example.test/allowed",
        ],
        { envOverlay: env, timeout: 5000 },
      );
      expect(missingAuth.stdout).toMatch(/\n407$/u);
      expect(JSON.stringify(records)).not.toContain(env.PASEO_PROJECT_PROXY_TOKEN);
      expect(readFileSync(auditStore.filePath, "utf8")).not.toContain(
        env.PASEO_PROJECT_PROXY_TOKEN,
      );
    } finally {
      await proxy.stop();
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
});
