import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import {
  createDefaultExternalProxyRules,
  type ProjectHttpPermissionRule,
} from "@getpaseo/protocol/messages";
import { describe, expect, it } from "vitest";
import { execCommand } from "../../utils/spawn.js";
import { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import {
  generateMitmCertificateAuthority,
  loadOrCreateMitmCa,
  signMitmLeafCertificate,
} from "./project-mitm-ca.js";
import { ProjectProxyRecorder } from "./project-proxy-recorder.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";

describe.skipIf(process.platform === "win32")("Project proxy MITM (TLS 中间人)", () => {
  it("forwards HTTPS to a verified TLS origin and returns 3xx for the client's next request", async () => {
    const home = mkdtempSync(path.join(tmpdir(), "paseo-mitm-origin-"));
    const proxyCa = await loadOrCreateMitmCa(home);
    const originCa = await generateMitmCertificateAuthority();
    const originLeaf = signMitmLeafCertificate(originCa, "example.test", false);
    const previousRoots = tls.getCACertificates("default");
    const observed: string[] = [];
    const authorized: string[] = [];
    const origin = https.createServer(
      { key: originLeaf.keyPem, cert: originLeaf.certPem },
      (req, res) => {
        observed.push(req.url!);
        if (req.url === "/start") {
          res.writeHead(302, { location: "/next" }).end();
          return;
        }
        res.end("real HTTPS origin");
      },
    );
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({
      projectId: "project-a",
      source: "agent_process",
      trustsHttpsInspectionCa: true,
    });
    const proxy = new ProjectEgressProxyServer({
      credentials,
      authorizer: {
        authorize: async ({ request }) => {
          if (request.kind === "http") authorized.push(request.url);
          return {
            allowed: true,
            reason: "default_allow",
            matchedRuleId: null,
            enforcement: "managed",
          };
        },
      },
      mitmCa: proxyCa.ca,
      isEnforcementEnabled: () => false,
      isHttpsPathCaptureEnabled: () => true,
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    try {
      tls.setDefaultCACertificates([...previousRoots, originCa.certPem]);
      origin.listen(0, "127.0.0.1");
      await once(origin, "listening");
      const address = await proxy.start();
      const base = `https://example.test:${(origin.address() as AddressInfo).port}`;
      const runCurl = (...extra: string[]) =>
        execCommand("/usr/bin/curl", [
          "--silent",
          "--show-error",
          "--max-time",
          "5",
          "--noproxy",
          "",
          "--cacert",
          proxyCa.certPath,
          "--proxy",
          `http://127.0.0.1:${address.port}`,
          "--proxy-header",
          `Proxy-Authorization: Bearer ${token}`,
          "--write-out",
          "\n%{http_code}",
          ...extra,
          `${base}/start`,
        ]);
      expect((await runCurl()).stdout).toBe("\n302");
      expect(observed).toEqual(["/start"]);
      expect((await runCurl("--location")).stdout).toBe("real HTTPS origin\n200");
      expect(observed).toEqual(["/start", "/start", "/next"]);
      expect(authorized.filter((url) => !url.endsWith("/"))).toEqual([
        `${base}/start`,
        `${base}/start`,
        `${base}/next`,
      ]);
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
      tls.setDefaultCACertificates(previousRoots);
      rmSync(home, { recursive: true, force: true });
    }
  }, 15000);

  it("independently controls HTTPS path capture and path-based enforcement", async () => {
    let enabled = false;
    let capture = false;
    let level: "weak" | "strong" | undefined;
    let domainOnlyTargets: { host: string; port: number }[] = [];
    const denyPrivate: ProjectHttpPermissionRule = {
      id: "deny-private",
      action: "deny",
      path: { type: "exact", value: "/private" },
    };
    let rules: ProjectHttpPermissionRule[] | undefined = [
      {
        id: "allow-example",
        action: "allow",
        hosts: [{ type: "exact", value: "example.test" }],
        methods: ["GET"],
        path: { type: "prefix", value: "/" },
      },
      denyPrivate,
    ];
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-mitm-"));
    const auditStore = new ProjectCallAuditStore({ directory: paseoHome });
    const history = new SecurityRequestHistoryStore({ directory: paseoHome });
    const collectedPaths = async () =>
      (
        await history.list({ scope: "global", kind: "external_proxy", view: "history" })
      ).records.flatMap((row) =>
        row.requestType.kind === "http" && row.requestType.method !== "CONNECT"
          ? [{ path: row.requestType.path, allowed: row.allowed }]
          : [],
      );
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: { get: async () => ({ projectId: "project-a" }) },
      projectRegistry: { get: async () => ({ projectId: "project-a", rootPath: null }) },
      isExternalProxyEnabled: () => enabled,
      getGlobalExternalProxyPolicy: () => ({ enabled, rules }),
      auditStore,
    });

    // 记录 authorizer 实际收到的 URL，用于证明「解密后按含 path 的完整 URL 授权」。
    const seenUrls: string[] = [];
    const originalAuthorize = authorizer.authorize.bind(authorizer);
    authorizer.authorize = async (input) => {
      seenUrls.push(input.request.url);
      return originalAuthorize(input);
    };

    const trust = await loadOrCreateMitmCa(paseoHome);
    const { ca, certPath: caPath } = trust;

    const upstreamCa = await generateMitmCertificateAuthority();
    const upstreamCaPath = path.join(paseoHome, "upstream-ca.pem");
    writeFileSync(upstreamCaPath, upstreamCa.certPem);
    const upstreamLeaf = signMitmLeafCertificate(upstreamCa, "example.test", false);
    const upstream = https.createServer(
      { key: upstreamLeaf.keyPem, cert: upstreamLeaf.certPem },
      (request, response) => response.end(`upstream:${request.url}`),
    );
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({ projectId: "project-a", source: "agent_process" });
    const { token: otherToken } = credentials.issue({
      projectId: "project-a",
      source: "agent_process",
    });
    const handshakeFailures: unknown[] = [];
    let passthroughConnections = 0;

    const proxy = new ProjectEgressProxyServer({
      host: "127.0.0.1",
      authorizer,
      credentials,
      isEnforcementEnabled: () => enabled,
      isHttpsPathCaptureEnabled: () => capture,
      getHttpsControlLevel: () => level,
      getHttpsDomainOnlyTargets: () => domainOnlyTargets,
      onHttpsHandshakeFailure: (failure) => {
        handshakeFailures.push(failure);
        void authorizer.recordHttpsInspectionFailure(failure);
      },
      mitmCa: ca,
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      connect: () => {
        passthroughConnections++;
        return net.connect((upstream.address() as AddressInfo).port, "127.0.0.1");
      },
      fetchImplementation: async () => new Response("mitm-proxied"),
    });

    try {
      upstream.listen(0, "127.0.0.1");
      await once(upstream, "listening");
      const address = await proxy.start();
      const request = (
        pathname: string,
        trustedCa?: string,
        envOverlay?: Record<string, string>,
        requestToken = token,
      ) =>
        execCommand(
          "/usr/bin/curl",
          [
            "--silent",
            "--show-error",
            "--max-time",
            "5",
            "--noproxy",
            "",
            ...(trustedCa ? ["--cacert", trustedCa] : []),
            "--proxy",
            `http://127.0.0.1:${address.port}`,
            "--proxy-header",
            `Proxy-Authorization: Bearer ${envOverlay ? new URL(envOverlay.HTTPS_PROXY!).password : requestToken}`,
            "--write-out",
            "\n%{http_code}",
            `https://example.test:443${pathname}`,
          ],
          { timeout: 8000, envOverlay },
        );

      // 关闭时，客户端只需信任上游证书，黑名单命中的路径仍可访问。
      expect((await request("/private", upstreamCaPath)).stdout).toBe("upstream:/private\n200");
      expect(seenUrls).not.toContain("https://example.test/private");
      expect(await collectedPaths()).toEqual([]);

      capture = true;
      // Processes launched before capture was enabled do not trust the proxy CA.
      expect((await request("/private", upstreamCaPath)).stdout).toBe("upstream:/private\n200");
      const recorder = new ProjectProxyRecorder({
        credentials,
        proxyServer: proxy,
        getHttpsInspectionTrust: () => trust,
      });
      const env = await recorder.prepare({ projectId: "project-a", source: "agent_process" });
      expect(env.NODE_EXTRA_CA_CERTS).toBe(trust.bundlePath);
      expect(env.SSL_CERT_FILE).toBe(trust.bundlePath);
      expect((await request("/private", env.SSL_CERT_FILE, env)).stdout).toBe("mitm-proxied\n200");
      expect(await collectedPaths()).toEqual([{ path: "/private", allowed: true }]);

      enabled = true;
      const connectionsBeforeFailedHandshake = passthroughConnections;
      await expect(request("/must-not-forward", upstreamCaPath)).rejects.toMatchObject({
        code: expect.any(Number),
        stdout: expect.stringMatching(/\n000$/u),
      });
      await expect
        .poll(() => handshakeFailures)
        .toEqual([
          expect.objectContaining({
            destination: "https://example.test/",
            projectId: "project-a",
            source: "agent_process",
            code: expect.any(String),
          }),
        ]);
      expect(passthroughConnections).toBe(connectionsBeforeFailedHandshake);
      expect(seenUrls).not.toContain("https://example.test/must-not-forward");
      expect(await collectedPaths()).toEqual([{ path: "/private", allowed: true }]);
      // A URL-specific allow cannot opt in to forwarding an opaque tunnel.
      await expect(request("/private", upstreamCaPath)).rejects.toMatchObject({
        stderr: expect.stringContaining("403"),
      });
      expect(passthroughConnections).toBe(connectionsBeforeFailedHandshake);
      rules = [
        ...rules!,
        {
          id: "allow-domain",
          action: "allow",
          hosts: [{ type: "exact", value: "example.test" }],
        },
      ];
      expect((await request("/private", upstreamCaPath)).stdout).toBe("upstream:/private\n200");
      // A different process credential still inspects that same domain.
      expect((await request("/private", caPath, undefined, otherToken)).stdout).toMatch(/\n403$/u);

      const existingTunnel = net.connect(address.port, address.host);
      existingTunnel.write(
        `CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`,
      );
      const tunnelClosed = once(existingTunnel, "close");
      const [connectReply] = await once(existingTunnel, "data");
      expect(String(connectReply)).toContain("200 Connection Established");
      level = "strong";
      proxy.resetHttpsFallbacks();
      await tunnelClosed;
      await expect(request("/private", upstreamCaPath)).rejects.toMatchObject({
        stdout: expect.stringMatching(/\n000$/u),
      });
      await expect(request("/private", upstreamCaPath)).rejects.toMatchObject({
        stdout: expect.stringMatching(/\n000$/u),
      });
      expect(passthroughConnections).toBe(connectionsBeforeFailedHandshake + 2);
      const failures = async () =>
        (
          await history.list({
            scope: "project",
            projectId: "project-a",
            kind: "external_proxy",
            view: "history",
          })
        ).records
          .filter((record) => record.reason.startsWith("https_decryption_failed:"))
          .map(({ allowed, reason, requestType }) => ({
            allowed,
            mode: reason.split(":")[1],
            requestType,
          }));
      await expect.poll(failures).toEqual(
        ["strong", "strong", "weak"].map((mode) => ({
          mode,
          allowed: false,
          requestType: {
            kind: "http",
            method: "CONNECT",
            protocol: "https",
            host: "example.test",
            port: 443,
            path: "/",
          },
        })),
      );
      expect((await request("/allowed", caPath)).stdout).toBe("mitm-proxied\n200");
      expect((await request("/private", caPath)).stdout).toMatch(/\n403$/u);
      expect(seenUrls).toContain("https://example.test/allowed");
      expect(seenUrls).toContain("https://example.test/private");
      expect(await collectedPaths()).toEqual([
        { path: "/private", allowed: false },
        { path: "/allowed", allowed: true },
        { path: "/private", allowed: false },
        { path: "/private", allowed: true },
      ]);
      const types = await history.list({ scope: "global", kind: "external_proxy", view: "types" });
      expect(types.summaries).toContainEqual(
        expect.objectContaining({
          requestType: expect.objectContaining({ method: "GET", path: "/private" }),
          count: 3,
        }),
      );

      capture = false;
      expect((await request("/uncaptured", caPath)).stdout).toBe("mitm-proxied\n200");
      expect((await request("/private", caPath)).stdout).toMatch(/\n403$/u);
      expect(await collectedPaths()).toHaveLength(4);
      const summary = (
        await history.list({ scope: "global", kind: "external_proxy", view: "history" })
      ).records.find((row) => row.reason.startsWith("https_request_denied:"));
      expect(summary).toMatchObject({
        requestType: { kind: "http", method: "CONNECT", host: "example.test", path: "/" },
        allowed: false,
        deniedLayer: "global_external_proxy",
        matchedRuleId: null,
      });
      expect(summary?.httpRequestContent).toBeUndefined();

      rules = undefined;
      expect((await request("/private", caPath)).stdout).toBe("mitm-proxied\n200");
      rules = [...createDefaultExternalProxyRules(), denyPrivate];
      expect((await request("/private", caPath)).stdout).toMatch(/\n403$/u);
      expect((await request("/allowed", caPath)).stdout).toBe("mitm-proxied\n200");
      rules = [];
      expect((await request("/allowed", caPath)).stdout).toMatch(/\n403$/u);

      proxy.resetHttpsFallbacks();
      level = "weak";
      rules = [...createDefaultExternalProxyRules(), denyPrivate];
      domainOnlyTargets = [{ host: "EXAMPLE.TEST", port: 8443 }];
      expect((await request("/private", caPath)).stdout).toMatch(/\n403$/u);
      domainOnlyTargets = [{ host: "EXAMPLE.TEST", port: 443 }];
      expect((await request("/private", upstreamCaPath, undefined, otherToken)).stdout).toBe(
        "upstream:/private\n200",
      );
      rules = [
        ...rules,
        { id: "deny-domain", action: "deny", hosts: [{ type: "exact", value: "example.test" }] },
      ];
      await expect(request("/allowed", upstreamCaPath)).rejects.toMatchObject({
        stderr: expect.stringContaining("403"),
      });
      rules = [...createDefaultExternalProxyRules(), denyPrivate];
      level = "strong";
      expect((await request("/private", caPath)).stdout).toMatch(/\n403$/u);

      enabled = false;
      domainOnlyTargets = [];
      expect((await request("/private", upstreamCaPath)).stdout).toBe("upstream:/private\n200");
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
      rmSync(paseoHome, { recursive: true, force: true });
    }
  }, 15000);
});
