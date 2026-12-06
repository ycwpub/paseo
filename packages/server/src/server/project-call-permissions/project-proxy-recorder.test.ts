import http from "node:http";
import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { execCommand } from "../../utils/spawn.js";
import { writeProjectConfigForProject } from "../project/project-config-storage.js";
import { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import { ProjectProxyRecorder } from "./project-proxy-recorder.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

describe("Project proxy recorder", async () => {
  it("keeps an idle process credential usable without occupying the expiring credential cache", async () => {
    let now = 0;
    const credentials = new ProjectEgressProxyCredentials({
      now: () => now,
      ttlMs: 1,
      maxEntries: 1,
    });
    const recorder = new ProjectProxyRecorder({
      proxyServer: { start: async () => ({ host: "127.0.0.1", port: 43123 }) },
      credentials,
    });
    const env = await recorder.prepare({ projectId: "project-a", source: "terminal_process" });
    now = 60 * 60 * 1000;
    credentials.issue({ projectId: "other", source: "agent_process" });
    expect(credentials.resolve(new URL(env.HTTP_PROXY!).password)).toEqual({
      projectId: "project-a",
      source: "terminal_process",
    });
  });

  it("forwards bodyless upstream responses without throwing outside request handling", async () => {
    const upstream = http.createServer((_request, response) => {
      response.writeHead(204);
      response.end();
    });
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const credentials = new ProjectEgressProxyCredentials();
    const proxy = new ProjectEgressProxyServer({
      credentials,
      isEnforcementEnabled: () => false,
      authorizer: {
        authorize: async () => ({
          allowed: true,
          reason: "policy_disabled",
          matchedRuleId: null,
          enforcement: "managed",
        }),
      },
    });
    try {
      const env = await new ProjectProxyRecorder({ proxyServer: proxy, credentials }).prepare({
        projectId: "project-a",
        source: "agent_process",
      });
      const port = (upstream.address() as { port: number }).port;
      const result = await execCommand(
        "/usr/bin/curl",
        [
          "--silent",
          "--max-time",
          "2",
          "--noproxy",
          "",
          "--write-out",
          "%{http_code}",
          `http://127.0.0.1:${port}/no-content`,
        ],
        { envOverlay: env, timeout: 3000 },
      );
      expect(result.stdout).toBe("204");
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("shares one listener when several Project launches start observation concurrently", async () => {
    const proxy = new ProjectEgressProxyServer({
      authorizer: {
        authorize: async () => {
          throw new Error("unused");
        },
      },
      credentials: new ProjectEgressProxyCredentials(),
    });
    try {
      const addresses = await Promise.all([proxy.start(), proxy.start(), proxy.start()]);
      expect(new Set(addresses.map((address) => address.port)).size).toBe(1);
    } finally {
      await proxy.stop();
    }
  });

  it("records real HTTP and CONNECT requests with enforcement off, then applies deny rules when enabled", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-recording-"));
    let enabled = false;
    const project = { projectId: "project-a", rootPath: null, displayName: "Project A" };
    const upstream = http.createServer((_request, response) => response.end("observed"));
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const targetPort = (upstream.address() as { port: number }).port;
    const auditStore = new ProjectCallAuditStore({ directory: paseoHome });
    const history = new SecurityRequestHistoryStore({ directory: paseoHome });
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: { get: async () => ({ projectId: project.projectId }) },
      projectRegistry: { get: async () => project },
      isExternalProxyEnabled: () => enabled,
      getGlobalExternalProxyPolicy: () => ({
        enabled,
        rules: [{ id: "deny-all", action: "deny" }],
      }),
      auditStore,
    });
    const credentials = new ProjectEgressProxyCredentials();
    const options = { authorizer, credentials, isEnforcementEnabled: () => enabled };
    const proxy = new ProjectEgressProxyServer(options);
    try {
      expect(
        (
          await writeProjectConfigForProject({
            paseoHome,
            project,
            config: {
              project: {
                permissions: {
                  enabled: true,
                  externalProxy: { enabled: true, rules: [{ id: "project-deny", action: "deny" }] },
                },
              },
            },
            expectedRevision: null,
          })
        ).ok,
      ).toBe(true);
      const recorder = new ProjectProxyRecorder({ proxyServer: proxy, credentials });
      const env = await recorder.prepare({
        projectId: project.projectId,
        workspaceId: "workspace-a",
        source: "agent_process",
      });
      expect(env.PASEO_PROJECT_NETWORK_ISOLATION).toBeUndefined();
      const request = (url: string, extraArgs: string[] = []) =>
        execCommand(
          "/usr/bin/curl",
          [
            "--silent",
            "--show-error",
            "--max-time",
            "3",
            "--noproxy",
            "",
            ...extraArgs,
            "--write-out",
            "\n%{http_code}",
            url,
          ],
          { envOverlay: env, timeout: 5000 },
        );
      expect((await request(`http://127.0.0.1:${targetPort}/before`)).stdout).toBe("observed\n200");
      expect(
        (await request(`http://127.0.0.1:${targetPort}/tunnel`, ["--proxytunnel"])).stdout,
      ).toBe("observed\n200");
      const observed = await history.list({ scope: "global", kind: "external_proxy" });
      expect(observed.records).toHaveLength(2);
      expect(observed.summaries).toHaveLength(2);
      expect(observed.records.every((r) => r.allowed && r.reason === "policy_disabled")).toBe(true);
      expect(observed.records.every((r) => r.workspaceId === "workspace-a")).toBe(true);
      expect(
        observed.records.map((r) => r.requestType.kind === "http" && r.requestType.method),
      ).toEqual(["CONNECT", "GET"]);
      expect(readFileSync(auditStore.filePath, "utf8")).not.toContain(
        new URL(env.HTTP_PROXY!).password,
      );
      enabled = true;
      expect((await request(`http://127.0.0.1:${targetPort}/after`)).stdout).toMatch(/\n403$/u);
      expect(
        (await history.list({ scope: "global", kind: "external_proxy" })).records[0]?.allowed,
      ).toBe(false);
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      rmSync(paseoHome, { recursive: true, force: true });
    }
  });
});
