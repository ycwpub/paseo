import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import tls from "node:tls";
import { describe, expect, it } from "vitest";
import { evaluateHttpPermissionLayer } from "@getpaseo/protocol/messages";
import { parseProjectProxyRequestTarget } from "./project-proxy-request-target.js";
import { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import { generateMitmCertificateAuthority, signMitmLeafCertificate } from "./project-mitm-ca.js";
import { requestPinnedAddress } from "./project-proxy-http-transport.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";
import { writeProjectConfigForProject } from "../project/project-config-storage.js";

async function wireRequest(input: {
  port: number;
  token: string;
  authority: string;
  target: string;
  hosts?: string[];
  connectHosts?: string[];
  ca?: string;
  sni?: string;
  innerToken?: string;
}): Promise<string> {
  const socket = net.connect(input.port, "127.0.0.1");
  await once(socket, "connect");
  let stream: net.Socket = socket;
  try {
    if (input.ca) {
      socket.write(
        `CONNECT ${input.authority} HTTP/1.1\r\n${(input.connectHosts ?? [input.authority])
          .map((host) => `Host: ${host}\r\n`)
          .join("")}Proxy-Authorization: Bearer ${input.token}\r\n\r\n`,
      );
      const [reply] = (await once(socket, "data")) as [Buffer];
      if (!reply.toString().startsWith("HTTP/1.1 200")) return reply.toString();
      stream = tls.connect({ socket, ca: input.ca, servername: input.sni ?? "example.test" });
      await once(stream, "secureConnect");
    }
    const hosts = (input.hosts ?? [input.authority]).map((host) => `Host: ${host}\r\n`).join("");
    stream.write(
      `GET ${input.target} HTTP/1.1\r\n${hosts}Proxy-Authorization: Bearer ${input.innerToken ?? input.token}\r\nConnection: close\r\n\r\n`,
    );
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks).toString();
  } finally {
    stream.destroy();
    socket.destroy();
  }
}

describe("URL parsing at the proxy wire boundary", async () => {
  it("shares a stable host identity with trial evaluation and refuses repeated root dots", async () => {
    const policy = {
      enabled: true,
      rules: [
        {
          id: "allow",
          action: "allow" as const,
          hosts: [{ type: "exact" as const, value: "example.com" }],
        },
      ],
    };
    for (const url of ["https://EXAMPLE.com./", "https://example.com。/"]) {
      const request = { url, method: "GET" };
      const trial = evaluateHttpPermissionLayer(policy, request, "global_external_proxy");
      const parsed = parseProjectProxyRequestTarget(url, { enforcePath: true });
      expect(
        evaluateHttpPermissionLayer(
          policy,
          { ...request, url: parsed.url.href },
          "global_external_proxy",
        ),
      ).toEqual(trial);
    }
    for (const url of ["https://example.com../", "https://example.com。./"]) {
      expect(
        evaluateHttpPermissionLayer(policy, { url, method: "GET" }, "global_external_proxy").reason,
      ).toBe("allowlist_miss");
      expect(() => parseProjectProxyRequestTarget(url, { enforcePath: true })).toThrow();
    }
  });

  it("returns 400 for malformed HTTP targets and forwards signed bytes to a real origin", async () => {
    const observed: string[] = [];
    const authorized: string[] = [];
    const dns: string[] = [];
    const origin = http.createServer((request, response) => {
      observed.push(request.url!);
      response.end("origin");
    });
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({ projectId: "p", source: "agent_process" });
    const proxy = new ProjectEgressProxyServer({
      credentials,
      isEnforcementEnabled: () => false,
      lookup: async (host) => {
        dns.push(host);
        return [{ address: "127.0.0.1", family: 4 }];
      },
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
    });
    try {
      origin.listen(0, "127.0.0.1");
      await once(origin, "listening");
      const { port } = await proxy.start();
      const authority = `EXAMPLE.test:${(origin.address() as AddressInfo).port}`;
      const target = "/v1/a%20b/%25value?sig=a%2Fb%252F";
      expect(
        await wireRequest({ port, token, authority, target: `http://${authority}${target}` }),
      ).toContain("200 OK");
      expect(observed).toEqual([target]);
      expect(authorized).toEqual([`http://${authority.toLowerCase()}${target}`]);
      expect(dns).toEqual(["example.test"]);
      expect(
        await wireRequest({ port, token, authority, target: `http://${authority}/signed?` }),
      ).toContain("200 OK");
      expect(observed).toEqual([target, "/signed?"]);
      const ipProxy = new ProjectEgressProxyServer({
        credentials,
        isEnforcementEnabled: () => true,
        authorizer: {
          authorize: async () => ({
            allowed: true,
            reason: "default_allow",
            matchedRuleId: null,
            enforcement: "managed",
          }),
        },
      });
      try {
        const ipAddress = await ipProxy.start();
        for (const ip of ["::ffff:127.0.0.1", "::ffff:7f00:1", "0:0:0:0:0:0:0:1"]) {
          const ipAuthority = `[${ip}]:${(origin.address() as AddressInfo).port}`;
          expect(
            await wireRequest({
              port: ipAddress.port,
              token,
              authority: ipAuthority,
              target: `http://${ipAuthority}/blocked`,
            }),
          ).toContain("restricted or private target address");
        }
        expect(observed).toEqual([target, "/signed?"]);
      } finally {
        await ipProxy.stop();
      }
      for (const malformed of ["http://example.test/a%", "/relative", "http://example.test/a#b"]) {
        expect(await wireRequest({ port, token, authority, target: malformed })).toContain(
          "400 Bad Request",
        );
      }
      expect(observed).toEqual([target, "/signed?"]);
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
    }
  });

  it("rejects ambiguous TLS requests and identity conflicts without weak fallback or path capture", async () => {
    const directory = mkdtempSync(path.join(tmpdir(), "paseo-url-parser-"));
    const ca = await generateMitmCertificateAuthority();
    const originCa = await generateMitmCertificateAuthority();
    const leaf = signMitmLeafCertificate(originCa, "example.test", false);
    const roots = tls.getCACertificates("default");
    const observed: string[] = [];
    const failures: string[] = [];
    let capture = false;
    let enforce = true;
    const origin = https.createServer({ key: leaf.keyPem, cert: leaf.certPem }, (req, res) => {
      observed.push(req.url!);
      res.end("origin");
    });
    const auditStore = new ProjectCallAuditStore({ directory });
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome: directory,
          project: { projectId: "p", rootPath: null },
          config: { project: { permissions: { enabled: true, defaultAction: "allow" } } },
          expectedRevision: null,
        })
      ).ok,
    ).toBe(true);
    const history = new SecurityRequestHistoryStore({ directory });
    const authorizer = new ProjectCallAuthorizer({
      paseoHome: directory,
      workspaceRegistry: { get: async () => null },
      projectRegistry: { get: async () => ({ projectId: "p", rootPath: null }) },
      getGlobalExternalProxyPolicy: () => ({ enabled: true }),
      isExternalProxyEnabled: () => enforce,
      auditStore,
    });
    const authorized: string[] = [];
    const authorize = authorizer.authorize.bind(authorizer);
    authorizer.authorize = async (input) => {
      if (input.request.kind === "http" && input.request.method !== "CONNECT") {
        authorized.push(input.request.url);
      }
      return authorize(input);
    };
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({
      projectId: "p",
      source: "agent_process",
      trustsHttpsInspectionCa: true,
    });
    const proxy = new ProjectEgressProxyServer({
      credentials,
      authorizer,
      mitmCa: ca,
      isEnforcementEnabled: () => enforce,
      isHttpsPathCaptureEnabled: () => capture,
      getHttpsControlLevel: () => "weak",
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      // Only DNS is redirected; forwarding and certificate validation remain real.
      fetchImplementation: async (url, init) =>
        requestPinnedAddress(new URL(String(url)), { address: "127.0.0.1", family: 4 }, init),
      onHttpsHandshakeFailure: (failure) => failures.push(failure.code),
    });
    try {
      tls.setDefaultCACertificates([...roots, originCa.certPem]);
      origin.listen(0, "127.0.0.1");
      await once(origin, "listening");
      const { port } = await proxy.start();
      const authority = `example.test:${(origin.address() as AddressInfo).port}`;
      const request = (
        target: string,
        extra: { hosts?: string[]; connectHosts?: string[]; sni?: string } = {},
      ) => wireRequest({ port, token, authority, target, ca: ca.certPem, ...extra });
      const signed = "/v1/a%20b/%E4%B8%AD/%25value?sig=a%2Fb%252F";
      expect(await request(signed, { hosts: [authority.toUpperCase()] })).toContain("200 OK");
      expect(observed).toEqual([signed]);
      expect(authorized).toEqual([`https://${authority}${signed}`]);
      expect(await request("/secret", { connectHosts: ["other.test"] })).toContain(
        "421 Misdirected Request",
      );
      expect(await request("/secret", { connectHosts: [authority, authority] })).toContain(
        "400 Bad Request",
      );
      const badPaths = [
        "/v1/../secret",
        "/v1/%2e%2e/secret",
        "/v1\\secret",
        "/v1/a%2fb",
        "/v1/%252fsecret",
        "/v1/%25%32%66secret",
        "/v1/%25252e%25252e/secret",
        "/v1/%fg",
        "//secret",
        "///secret",
      ];
      for (const target of badPaths) expect(await request(target)).toContain("400 Bad Request");
      expect(await request("/v1/secret?token=private", { hosts: ["other.test"] })).toContain(
        "421 Misdirected Request",
      );
      expect(await request("/v1/secret", { hosts: [authority, authority] })).toContain(
        "400 Bad Request",
      );
      await expect(request("/v1/secret", { sni: "other.test" })).rejects.toThrow();
      expect(failures).toContain("PROJECT_PROXY_SNI_MISMATCH");
      // A TLS identity rejection must not turn the next CONNECT into an opaque tunnel.
      expect(await request("/v1/../secret")).toContain("400 Bad Request");
      expect(observed).toEqual([signed]);
      const records = (
        await history.list({
          scope: "global",
          kind: "external_proxy",
          view: "history",
        })
      ).records;
      expect(
        records.some((row) => !row.allowed && row.reason.includes("PROJECT_PROXY_AMBIGUOUS_PATH")),
      ).toBe(true);
      expect(
        records.every(
          (row) =>
            row.requestType.kind === "http" &&
            row.requestType.method === "CONNECT" &&
            row.requestType.path === "/",
        ),
      ).toBe(true);
      const persisted = readFileSync(auditStore.filePath, "utf8");
      expect(persisted).not.toContain("secret");
      expect(persisted).not.toContain("token=private");
      capture = true;
      expect(await request("/v1/%252fsecret")).toContain("400 Bad Request");
      enforce = false;
      expect(await request("/v1/../observation")).toContain("200 OK");
      expect(observed).toEqual([signed, "/observation"]);
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
      tls.setDefaultCACertificates(roots);
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("binds concurrent HTTPS requests to their CONNECT Project despite spoofed inner credentials", async () => {
    const ca = await generateMitmCertificateAuthority();
    const originLeaf = signMitmLeafCertificate(ca, "example.test", false);
    const roots = tls.getCACertificates("default");
    const authorized: { projectId?: string; url: string }[] = [];
    const observed: string[] = [];
    const origin = https.createServer(
      { key: originLeaf.keyPem, cert: originLeaf.certPem },
      (request, response) => {
        expect(request.headers["proxy-authorization"]).toBeUndefined();
        observed.push(request.url!);
        response.end("origin");
      },
    );
    const credentials = new ProjectEgressProxyCredentials();
    const tokenA = credentials.issue({ projectId: "a", source: "agent_process" }).token;
    const tokenB = credentials.issue({ projectId: "b", source: "agent_process" }).token;
    const proxy = new ProjectEgressProxyServer({
      credentials,
      mitmCa: ca,
      isEnforcementEnabled: () => true,
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      fetchImplementation: async (url, init) =>
        requestPinnedAddress(new URL(String(url)), { address: "127.0.0.1", family: 4 }, init),
      authorizer: {
        authorize: async ({ projectId, request }) => {
          if (request.kind === "http" && request.method !== "CONNECT") {
            authorized.push({ projectId, url: request.url });
          }
          return {
            allowed: true,
            reason: "default_allow",
            matchedRuleId: null,
            enforcement: "managed",
          };
        },
      },
    });
    try {
      tls.setDefaultCACertificates([...roots, ca.certPem]);
      origin.listen(0, "127.0.0.1");
      await once(origin, "listening");
      const { port } = await proxy.start();
      const authority = `example.test:${(origin.address() as AddressInfo).port}`;
      const replies = await Promise.all([
        wireRequest({
          port,
          authority,
          token: tokenA,
          innerToken: tokenB,
          target: "/a",
          ca: ca.certPem,
        }),
        wireRequest({
          port,
          authority,
          token: tokenB,
          innerToken: tokenA,
          target: "/b",
          ca: ca.certPem,
        }),
      ]);
      expect(replies.every((reply) => reply.includes("200 OK"))).toBe(true);
      expect(authorized).toEqual(
        expect.arrayContaining([
          { projectId: "a", url: `https://${authority}/a` },
          { projectId: "b", url: `https://${authority}/b` },
        ]),
      );
      expect(authorized).toHaveLength(2);
      expect(observed.sort()).toEqual(["/a", "/b"]);
    } finally {
      await proxy.stop();
      await new Promise<void>((resolve) => origin.close(() => resolve()));
      tls.setDefaultCACertificates(roots);
    }
  });
});
