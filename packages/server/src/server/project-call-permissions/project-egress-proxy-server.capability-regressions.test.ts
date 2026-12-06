import http from "node:http";
import { once } from "node:events";
import net from "node:net";
import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  subscribeProjectHttpPolicyChanges,
  writeProjectConfigForProject,
} from "../project/project-config-storage.js";
import { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import { ProjectCallAuditStore } from "./project-call-audit-store.js";
import { SecurityRequestHistoryStore } from "./security-request-history-store.js";
import { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";

const servers: ProjectEgressProxyServer[] = [];
const upstreams: http.Server[] = [];
const directories: string[] = [];

interface ReceivedRequest {
  method: string;
  url: string;
  body: Buffer;
}

async function recordUpstreamRequest(
  request: http.IncomingMessage,
  response: http.ServerResponse,
  received: ReceivedRequest[],
): Promise<void> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  expect(request.headers["proxy-authorization"]).toBeUndefined();
  received.push({ method: request.method!, url: request.url!, body: Buffer.concat(chunks) });
  response.end("ok");
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.stop()));
  for (const server of upstreams.splice(0)) {
    const closed = once(server, "close");
    server.close();
    await closed;
  }
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

async function proxyRequest(input: {
  port: number;
  target: string;
  token?: string;
  authorization?: string;
  method?: string;
  body?: string | Buffer;
  contentType?: string;
}): Promise<{ status: number; body: string }> {
  const headers: Record<string, string> = {};
  if (input.body !== undefined) headers["Content-Length"] = String(Buffer.byteLength(input.body));
  if (input.contentType) headers["Content-Type"] = input.contentType;
  if (input.authorization) {
    headers["Proxy-Authorization"] = input.authorization;
  } else if (input.token) {
    headers["Proxy-Authorization"] = `Bearer ${input.token}`;
  }
  const request = http.request({
    host: "127.0.0.1",
    port: input.port,
    method: input.method ?? "GET",
    path: input.target,
    headers,
  });
  request.end(input.body);
  const [response] = (await once(request, "response")) as [http.IncomingMessage];
  const chunks: Buffer[] = [];
  for await (const chunk of response) chunks.push(Buffer.from(chunk));
  return {
    status: response.statusCode ?? 0,
    body: Buffer.concat(chunks).toString("utf8"),
  };
}

async function proxyConnect(input: {
  port: number;
  target: string;
  token: string;
}): Promise<string> {
  const socket = net.connect(input.port, "127.0.0.1");
  await once(socket, "connect");
  socket.end(
    `CONNECT ${input.target} HTTP/1.1\r\nHost: ${input.target}\r\nProxy-Authorization: Bearer ${input.token}\r\n\r\n`,
  );
  const chunks: Buffer[] = [];
  for await (const chunk of socket) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString("utf8");
}

function ignoreUpstreamSocketErrors(socket: net.Socket): void {
  socket.on("error", async () => {
    // The abort test intentionally resets the tunnel.
  });
}

describe("ProjectEgressProxyServer", async () => {
  it("returns a redirect to the client without requesting the next URL", async () => {
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({ projectId: "project-a", source: "agent_process" });
    const fetchImplementation = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        new Response(null, { status: 302, headers: { location: "https://example.test/next" } }),
      );
    const server = new ProjectEgressProxyServer({
      credentials,
      authorizer: { authorize: vi.fn() },
      fetchImplementation,
    });
    servers.push(server);
    const { port } = await server.start();
    const result = await proxyRequest({ port, token, target: "https://example.test/start" });
    expect(result.status).toBe(302);
    expect(fetchImplementation).toHaveBeenCalledTimes(1);
  });

  it("forwards a live upstream stream and cancels it when the client disconnects", async () => {
    const upstream = http.createServer((_request, response) => {
      response.writeHead(200, {
        "content-type": "text/event-stream",
        "set-cookie": ["first=1", "second=2"],
      });
      response.write("data: ready\n\n");
    });
    upstreams.push(upstream);
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const upstreamClosed = once(upstream, "connection").then(([socket]) => once(socket, "close"));
    const credentials = new ProjectEgressProxyCredentials();
    const { token } = credentials.issue({ projectId: "project-a", source: "agent_process" });
    const server = new ProjectEgressProxyServer({
      credentials,
      authorizer: { authorize: vi.fn() },
      isEnforcementEnabled: () => false,
    });
    servers.push(server);
    const { port } = await server.start();
    const origin = upstream.address() as net.AddressInfo;
    const request = http.get({
      host: "127.0.0.1",
      port,
      path: `http://127.0.0.1:${origin.port}/stream`,
      headers: { "proxy-authorization": `Bearer ${token}` },
      signal: AbortSignal.timeout(800),
    });
    try {
      const [response] = (await once(request, "response")) as [http.IncomingMessage];
      const [chunk] = await once(response, "data");
      expect(String(chunk)).toBe("data: ready\n\n");
      expect(response.headers["set-cookie"]).toEqual(["first=1", "second=2"]);
      response.destroy();
      await upstreamClosed;
    } finally {
      request.destroy();
      upstream.closeAllConnections();
    }
  });

  it("closes the affected Project's existing opaque tunnel without closing other Projects", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "paseo-proxy-rule-change-"));
    directories.push(paseoHome);
    const upstream = net.createServer((socket) => socket.pipe(socket));
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const credentials = new ProjectEgressProxyCredentials();
    const server = new ProjectEgressProxyServer({
      credentials,
      authorizer: { authorize: vi.fn() },
      isEnforcementEnabled: () => false,
      resolveWorkspaceProjectId: async (workspaceId) => workspaceId.replace("workspace", "project"),
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
      connect: () => net.connect((upstream.address() as net.AddressInfo).port, "127.0.0.1"),
    });
    const { port } = await server.start();
    const detach = subscribeProjectHttpPolicyChanges(paseoHome, (projectId) =>
      server.revokeOpaqueTunnels(projectId),
    );
    const open = async (workspaceId: string) => {
      const { token } = credentials.issue({ workspaceId, source: "agent_process" });
      const socket = net.connect(port, "127.0.0.1");
      socket.write(
        `CONNECT example.test:443 HTTP/1.1\r\nHost: example.test:443\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`,
      );
      expect(String((await once(socket, "data"))[0])).toContain("200 Connection Established");
      return socket;
    };
    const first = await open("workspace-a");
    const second = await open("workspace-b");
    try {
      const firstClosed = once(first, "close", { signal: AbortSignal.timeout(1000) });
      expect(
        (
          await writeProjectConfigForProject({
            paseoHome,
            project: { projectId: "project-a", rootPath: null },
            expectedRevision: null,
            config: {
              project: {
                directoryMode: "multiple",
                permissions: { externalProxy: { enabled: true, rules: [] } },
              },
            },
          })
        ).ok,
      ).toBe(true);
      await firstClosed;
      second.write("still connected");
      expect(String((await once(second, "data", { signal: AbortSignal.timeout(1000) }))[0])).toBe(
        "still connected",
      );
    } finally {
      detach();
      first.destroy();
      second.destroy();
      await server.stop();
      await new Promise<void>((resolve) => upstream.close(() => resolve()));
    }
  });

  it("captures real GET and PUT traffic to private JSONL without changing forwarding or contacting denied targets", async () => {
    const paseoHome = mkdtempSync(path.join(tmpdir(), "proxy-content-"));
    directories.push(paseoHome);
    const directory = path.join(paseoHome, "audit");
    const project = { projectId: "content-project", rootPath: null, displayName: "Content" };
    expect(
      (
        await writeProjectConfigForProject({
          paseoHome,
          project,
          expectedRevision: null,
          config: { project: { permissions: { externalProxy: { enabled: false, rules: [] } } } },
        })
      ).ok,
    ).toBe(true);
    const received: ReceivedRequest[] = [];
    const upstream = http.createServer((request, response) => {
      void recordUpstreamRequest(request, response, received);
    });
    upstreams.push(upstream);
    upstream.listen(0, "127.0.0.1");
    await once(upstream, "listening");
    const upstreamPort = (upstream.address() as net.AddressInfo).port;
    const target = `http://127.0.0.1:${upstreamPort}`;
    const authorizer = new ProjectCallAuthorizer({
      paseoHome,
      workspaceRegistry: { get: async () => null },
      projectRegistry: { get: async () => project },
      getGlobalExternalProxyPolicy: () => ({
        enabled: true,
        rules: [
          { id: "allow-local", action: "allow", hosts: [{ type: "exact", value: "127.0.0.1" }] },
          { id: "deny-path", action: "deny", path: { type: "exact", value: "/denied" } },
          { id: "deny-connect", action: "deny", methods: ["CONNECT"] },
        ],
      }),
      auditStore: new ProjectCallAuditStore({ directory }),
    });
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "proxy-private-token",
    });
    const { token } = credentials.issue({ projectId: project.projectId, source: "agent_process" });
    const proxy = new ProjectEgressProxyServer({
      authorizer,
      credentials,
      isEnforcementEnabled: () => false,
    });
    servers.push(proxy);
    const { port } = await proxy.start();
    const query = "?page=2&token=query-private-value";
    expect(await proxyRequest({ port, token, target: `${target}/get${query}` })).toEqual({
      status: 200,
      body: "ok",
    });
    const body =
      '{ "name": "item", "password": "body-private-value", "note": "Bearer bearer-private-value" }\n';
    expect(
      await proxyRequest({
        port,
        token,
        target: `${target}/put`,
        method: "PUT",
        body,
        contentType: "application/json",
      }),
    ).toEqual({ status: 200, body: "ok" });
    expect(received).toEqual([
      { method: "GET", url: `/get${query}`, body: Buffer.alloc(0) },
      { method: "PUT", url: "/put", body: Buffer.from(body) },
    ]);
    expect(
      (
        await proxyRequest({
          port,
          token,
          target: `${target}/denied?secret=denied-private-value`,
          method: "PUT",
          body,
          contentType: "application/json",
        })
      ).status,
    ).toBe(403);
    expect(received).toHaveLength(2);
    const large = "x".repeat(20_000);
    expect(
      (
        await proxyRequest({
          port,
          token,
          target: `${target}/large`,
          method: "PUT",
          body: large,
          contentType: "text/plain",
        })
      ).status,
    ).toBe(200);
    const binary = Buffer.from([0, 255, 1, 2]);
    expect(
      (
        await proxyRequest({
          port,
          token,
          target: `${target}/binary`,
          method: "PUT",
          body: binary,
          contentType: "application/octet-stream",
        })
      ).status,
    ).toBe(200);
    expect(received[2]?.body).toEqual(Buffer.from(large));
    expect(received[3]?.body).toEqual(binary);
    const pem = "-----BEGIN PRIVATE KEY-----\nprivate-pem-material\n-----END PRIVATE KEY-----";
    expect(
      (
        await proxyRequest({
          port,
          token,
          target: `${target}/pem`,
          method: "PUT",
          body: pem,
          contentType: "text/plain",
        })
      ).status,
    ).toBe(200);
    expect(received[4]?.body).toEqual(Buffer.from(pem));
    expect(await proxyConnect({ port, token, target: `127.0.0.1:${upstreamPort}` })).toContain(
      "403 Forbidden",
    );
    expect(received).toHaveLength(5);
    const page = await new SecurityRequestHistoryStore({ directory }).list({
      scope: "global",
      kind: "external_proxy",
    });
    expect(page.records.map((record) => record.httpRequestContent?.bodyStatus)).toEqual([
      "encrypted",
      "unavailable",
      "binary",
      "captured",
      "captured",
      "captured",
      "empty",
    ]);
    expect(page.records[1]?.httpRequestContent).toMatchObject({
      body: null,
      bodyBytes: Buffer.byteLength(pem),
      bodyStatus: "unavailable",
      redacted: true,
    });
    expect(page.records[4]).toMatchObject({
      allowed: false,
      httpRequestContent: { query: "secret=%5BREDACTED%5D", redacted: true },
    });
    expect(page.records[3]?.httpRequestContent).toMatchObject({
      body: large.slice(0, 16_384),
      bodyBytes: 20_000,
      truncated: true,
    });
    expect(page.records[5]?.httpRequestContent).toMatchObject({
      body: '{"name":"item","password":"[REDACTED]","note":"Bearer [REDACTED]"}',
      bodyBytes: Buffer.byteLength(body),
      redacted: true,
    });
    expect(page.records[6]?.httpRequestContent).toMatchObject({
      query: "page=2&token=%5BREDACTED%5D",
      body: null,
      bodyBytes: 0,
    });
    expect(JSON.stringify(page.summaries)).not.toContain("httpRequestContent");
    const file = path.join(directory, "project-call-audit.jsonl");
    expect(readFileSync(file, "utf8")).not.toMatch(
      /private-value|proxy-private-token|proxy-authorization|private-pem-material|BEGIN PRIVATE KEY/iu,
    );
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(
      await new SecurityRequestHistoryStore({ directory }).list({
        scope: "global",
        kind: "external_proxy",
      }),
    ).toEqual(page);
  });

  it("requires a live proxy credential", async () => {
    const server = new ProjectEgressProxyServer({
      authorizer: { authorize: vi.fn() },
      credentials: new ProjectEgressProxyCredentials(),
      fetchImplementation: vi.fn(),
    });
    servers.push(server);
    const address = await server.start();

    await expect(
      proxyRequest({ port: address.port, target: "http://example.com/private" }),
    ).resolves.toEqual({
      status: 407,
      body: "Project proxy authentication required",
    });
  });

  it("authorizes and forwards an absolute HTTP request without leaking proxy credentials", async () => {
    const authorize = vi.fn(async () => ({
      allowed: true,
      reason: "matched_allow" as const,
      matchedRuleId: "allow-example",
      enforcement: "strict" as const,
    }));
    const fetchImplementation = vi.fn<typeof fetch>(async (_url, init) => {
      const headers = new Headers(init?.headers);
      expect(headers.has("proxy-authorization")).toBe(false);
      return new Response("proxied", { status: 200 });
    });
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "secret-token",
    });
    const issued = credentials.issue({
      workspaceId: "workspace-a",
      source: "agent_process",
    });
    const server = new ProjectEgressProxyServer({
      authorizer: { authorize },
      credentials,
      fetchImplementation,
    });
    servers.push(server);
    const address = await server.start();

    await expect(
      proxyRequest({
        port: address.port,
        target: "http://example.com/v1/items?limit=1",
        token: issued.token,
      }),
    ).resolves.toEqual({ status: 200, body: "proxied" });
    expect(authorize).toHaveBeenCalledWith({
      workspaceId: "workspace-a",
      source: "agent_process",
      request: {
        kind: "http",
        url: "http://example.com/v1/items?limit=1",
        method: "GET",
      },
      httpRequestContent: {
        query: "limit=1",
        body: null,
        contentType: null,
        bodyBytes: 0,
        bodyStatus: "empty",
        truncated: false,
        redacted: false,
      },
    });
  });

  it("accepts Basic proxy authentication emitted by standard proxy URLs", async () => {
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "basic-token",
    });
    credentials.issue({ workspaceId: "workspace-a", source: "agent_process" });
    const server = new ProjectEgressProxyServer({
      authorizer: {
        authorize: async () => ({
          allowed: true,
          reason: "matched_allow",
          matchedRuleId: "allow-example",
          enforcement: "strict",
        }),
      },
      credentials,
      fetchImplementation: async () => new Response("basic-ok"),
    });
    servers.push(server);
    const address = await server.start();

    await expect(
      proxyRequest({
        port: address.port,
        target: "http://example.com/",
        authorization: `Basic ${Buffer.from("paseo:basic-token").toString("base64")}`,
      }),
    ).resolves.toEqual({ status: 200, body: "basic-ok" });
  });

  it("returns a permission failure without contacting the target", async () => {
    const fetchImplementation = vi.fn<typeof fetch>();
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "denied-token",
    });
    credentials.issue({ workspaceId: "workspace-a", source: "agent_process" });
    const server = new ProjectEgressProxyServer({
      authorizer: {
        authorize: async () => {
          throw new Error("PROJECT_PERMISSION_DENIED");
        },
      },
      credentials,
      fetchImplementation,
    });
    servers.push(server);
    const address = await server.start();

    await expect(
      proxyRequest({
        port: address.port,
        target: "http://example.com/private",
        token: "denied-token",
      }),
    ).resolves.toEqual({
      status: 403,
      body: "PROJECT_PERMISSION_DENIED",
    });
    expect(fetchImplementation).not.toHaveBeenCalled();
  });

  it("rejects CONNECT when DNS resolves to any restricted address", async () => {
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "connect-token",
    });
    credentials.issue({ workspaceId: "workspace-a", source: "agent_process" });
    const server = new ProjectEgressProxyServer({
      authorizer: {
        authorize: async () => ({
          allowed: true,
          reason: "matched_allow",
          matchedRuleId: "allow-host",
          enforcement: "strict",
        }),
      },
      credentials,
      lookup: async () => [
        { address: "8.8.8.8", family: 4 },
        { address: "127.0.0.1", family: 4 },
      ],
    });
    servers.push(server);
    const address = await server.start();

    await expect(
      proxyConnect({
        port: address.port,
        target: "api.example.com:443",
        token: "connect-token",
      }),
    ).resolves.toContain("502 Bad Gateway");
  });

  it("rejects ordinary HTTP when DNS resolves to a restricted address", async () => {
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "http-rebind-token",
    });
    credentials.issue({ workspaceId: "workspace-a", source: "agent_process" });
    const server = new ProjectEgressProxyServer({
      authorizer: {
        authorize: async () => ({
          allowed: true,
          reason: "matched_allow",
          matchedRuleId: "allow-hostname",
          enforcement: "strict",
        }),
      },
      credentials,
      lookup: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    servers.push(server);
    const address = await server.start();

    await expect(
      proxyRequest({
        port: address.port,
        target: "http://rebind.example.test/private",
        token: "http-rebind-token",
      }),
    ).resolves.toEqual({
      status: 502,
      body: "Project proxy rejected a restricted or private target address",
    });
  });

  it("does not crash when a client aborts an established CONNECT tunnel", async () => {
    const credentials = new ProjectEgressProxyCredentials({
      createToken: () => "abort-token",
    });
    const { token } = credentials.issue({ projectId: "abort-project", source: "agent_process" });

    const upstream = net.createServer(ignoreUpstreamSocketErrors);
    const upstreamListening = once(upstream, "listening");
    upstream.listen(0, "127.0.0.1");
    await upstreamListening;
    const upstreamPort = (upstream.address() as net.AddressInfo).port;

    const server = new ProjectEgressProxyServer({
      authorizer: {
        authorize: async () => ({
          allowed: true,
          reason: "matched_allow",
          matchedRuleId: "allow-host",
          enforcement: "strict",
        }),
      },
      credentials,
      lookup: async () => [{ address: "8.8.8.8", family: 4 }],
      connect: () => net.connect(upstreamPort, "127.0.0.1"),
    });
    servers.push(server);
    const address = await server.start();

    try {
      const socket = net.connect(address.port, "127.0.0.1");
      await once(socket, "connect");
      socket.write(
        `CONNECT 127.0.0.1:${upstreamPort} HTTP/1.1\r\nHost: 127.0.0.1:${upstreamPort}\r\nProxy-Authorization: Bearer ${token}\r\n\r\n`,
      );
      const established = await new Promise<string>((resolve) =>
        socket.once("data", (chunk) => resolve(chunk.toString())),
      );
      expect(established).toContain("200 Connection Established");

      // 客户端异常关闭（RST）：此前会触发未处理的 read ECONNRESET 并拖垮代理进程。
      socket.destroy();
      await new Promise((resolve) => setTimeout(resolve, 120));

      // 代理仍存活：无效凭证的 CONNECT 应返回 407，而非进程已崩溃。
      await expect(
        proxyConnect({ port: address.port, target: "example.com:443", token: "bad-token" }),
      ).resolves.toContain("407");
    } finally {
      const upstreamClosed = once(upstream, "close");
      upstream.close();
      await upstreamClosed;
    }
  });
});
