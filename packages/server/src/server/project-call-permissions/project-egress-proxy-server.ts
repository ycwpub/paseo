import http, { type IncomingMessage, type ServerResponse } from "node:http";
import https from "node:https";
import { lookup as dnsLookup } from "node:dns/promises";
import net, { type AddressInfo, type Socket } from "node:net";
import tls from "node:tls";
import type { Duplex } from "node:stream";
import type {
  ProjectHttpsControlLevel,
  ProjectHttpsDomainOnlyTargets,
} from "@getpaseo/protocol/messages";
import type { HttpsInspectionFailure } from "./project-call-audit-store.js";
import type { ProjectCallAuthorizer } from "./project-call-authorizer.js";
import type {
  ProjectEgressProxyCredentialContext,
  ProjectEgressProxyCredentials,
} from "./project-egress-proxy-credentials.js";
import { projectFetch } from "./project-http-client.js";
import { PROJECT_BROWSER_PROXY_SOURCE } from "./project-browser-proxy-leases.js";
import type { ManagedModelGateway } from "./managed-model-gateway.js";
import {
  signMitmLeafCertificate,
  type MitmCertificateAuthority,
  type MitmLeafCertificate,
} from "./project-mitm-ca.js";
import {
  authorizeProjectProxyTarget,
  isRestrictedProjectProxyAddress,
  parseProjectProxyConnectTarget,
  type ProjectProxyConnectTarget,
} from "./project-egress-proxy-policy.js";

const MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);
const MAX_PROXY_RESPONSE_BYTES = 32 * 1024 * 1024;
const HTTPS_HANDSHAKE_TIMEOUT_MS = 10_000;
const HTTPS_FALLBACK_TTL_MS = 60_000;
const MAX_HTTPS_FALLBACK_ENTRIES = 4_096;

export interface ProjectEgressProxyAddress {
  host: string;
  port: number;
}

interface ProjectHttpsHandshakeFailure extends HttpsInspectionFailure {
  workspaceId?: string;
  projectId?: string;
}

export interface ProjectEgressProxyServerOptions {
  authorizer: Pick<ProjectCallAuthorizer, "authorize">;
  credentials: ProjectEgressProxyCredentials;
  fetchImplementation?: typeof fetch;
  host?: string;
  port?: number;
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  connect?: (options: { host: string; port: number; family: number }) => Socket;
  isEnforcementEnabled?: () => boolean;
  isHttpsPathCaptureEnabled?: () => boolean;
  getHttpsControlLevel?: () => ProjectHttpsControlLevel | undefined;
  getHttpsDomainOnlyTargets?: () => ProjectHttpsDomainOnlyTargets | undefined;
  onHttpsHandshakeFailure?: (failure: ProjectHttpsHandshakeFailure) => void;
  managedModelGateway?: ManagedModelGateway;
  /** Terminates TLS for HTTPS rule evaluation or path capture. */
  mitmCa?: MitmCertificateAuthority;
}

async function lookupAll(hostname: string): Promise<Array<{ address: string; family: number }>> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

function proxyToken(request: IncomingMessage): string | null {
  const header = request.headers["proxy-authorization"];
  const value = Array.isArray(header) ? header[0] : header;
  const normalized = value?.trim() ?? "";
  const bearer = /^Bearer ([A-Za-z0-9_-]+)$/u.exec(normalized);
  if (bearer) return bearer[1] ?? null;
  const basic = /^Basic ([A-Za-z0-9+/=]+)$/u.exec(normalized);
  if (!basic) return null;
  try {
    const decoded = Buffer.from(basic[1]!, "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    return decoded.slice(0, separator) === "paseo" && separator > 0
      ? decoded.slice(separator + 1)
      : null;
  } catch {
    return null;
  }
}

function writeText(response: ServerResponse, status: number, body: string): void {
  response.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

async function readRequestBody(request: IncomingMessage): Promise<Buffer | undefined> {
  if (request.method === "GET" || request.method === "HEAD") return undefined;
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of request) {
    const buffer = Buffer.from(chunk);
    total += buffer.length;
    if (total > MAX_REQUEST_BODY_BYTES) {
      throw new Error(`Project proxy request body exceeds ${MAX_REQUEST_BODY_BYTES} bytes`);
    }
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function forwardedHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, rawValue] of Object.entries(request.headers)) {
    if (HOP_BY_HOP_HEADERS.has(name.toLowerCase()) || rawValue === undefined) continue;
    if (Array.isArray(rawValue)) {
      for (const value of rawValue) headers.append(name, value);
    } else {
      headers.set(name, rawValue);
    }
  }
  return headers;
}

function fetchInputUrl(input: string | URL | Request): URL {
  if (input instanceof URL) return input;
  return new URL(typeof input === "string" ? input : input.url);
}

function proxyErrorStatus(error: unknown, message: string): 403 | 502 {
  return (error instanceof Error &&
    "code" in error &&
    error.code === "PROJECT_PERMISSION_DENIED") ||
    message.includes("PROJECT_PERMISSION_DENIED")
    ? 403
    : 502;
}

export class ProjectEgressProxyServer {
  private readonly server: http.Server;
  private readonly host: string;
  private readonly port: number;
  private readonly options: ProjectEgressProxyServerOptions;
  private address: ProjectEgressProxyAddress | null = null;
  private readonly secureFetch: typeof fetch;
  private readonly mitmLeafCache = new Map<string, MitmLeafCertificate>();
  private readonly httpsFallbackExpiry = new Map<string, number>();
  private readonly httpsFallbackSockets = new Set<Duplex>();
  private readonly browserConnections = new Map<string, Set<Duplex>>();
  private httpsFallbackGeneration = 0;
  private starting: Promise<ProjectEgressProxyAddress> | null = null;

  public constructor(options: ProjectEgressProxyServerOptions) {
    this.options = options;
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 0;
    this.secureFetch = options.fetchImplementation ?? this.createPinnedFetch();
    this.server = http.createServer((request, response) => {
      if (!this.options.managedModelGateway?.handle(request, response)) {
        void this.handleRequest(request, response);
      }
    });
    this.server.on("connect", (request, socket, head) => {
      void this.handleConnect(request, socket, head);
    });
    // 客户端在 HTTP 层发来畸形请求时避免 unhandled 'clientError' 拖垮代理进程。
    this.server.on("clientError", (_error, socket) => socket.destroy());
    // 兜底：任何被 http 服务器接受又未走业务路径的连接，其 socket error 都不应冒泡成未捕获异常。
    this.server.on("connection", (socket) => socket.on("error", () => {}));
  }

  public async start(): Promise<ProjectEgressProxyAddress> {
    if (this.address) return this.address;
    if (this.starting) return this.starting;
    this.starting = this.listen();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async listen(): Promise<ProjectEgressProxyAddress> {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => {
        this.server.off("listening", onListening);
        reject(error);
      };
      const onListening = () => {
        this.server.off("error", onError);
        resolve();
      };
      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.port, this.host);
    });
    const address = this.server.address() as AddressInfo;
    this.address = { host: address.address, port: address.port };
    return this.address;
  }

  public async stop(): Promise<void> {
    await this.starting;
    this.options.managedModelGateway?.close();
    this.resetHttpsFallbacks();
    this.closeBrowserConnections();
    if (!this.server.listening) {
      this.address = null;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      this.server.close((error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
    });
    this.address = null;
  }

  public closeConnections(token: string): void {
    const sockets = this.browserConnections.get(token);
    this.browserConnections.delete(token);
    for (const socket of sockets ?? []) socket.destroy();
  }

  public closeBrowserConnections(): void {
    for (const token of this.browserConnections.keys()) this.closeConnections(token);
  }

  private trackBrowserConnection(
    token: string | null,
    credential: ProjectEgressProxyCredentialContext,
    socket: Duplex,
  ): void {
    if (!token || credential.source !== PROJECT_BROWSER_PROXY_SOURCE) return;
    const sockets = this.browserConnections.get(token) ?? new Set<Duplex>();
    if (sockets.has(socket)) return;
    sockets.add(socket);
    this.browserConnections.set(token, sockets);
    socket.once("close", () => {
      sockets.delete(socket);
      if (!sockets.size && this.browserConnections.get(token) === sockets) {
        this.browserConnections.delete(token);
      }
    });
  }

  public resetHttpsFallbacks(): void {
    this.httpsFallbackGeneration++;
    this.httpsFallbackExpiry.clear();
    for (const socket of this.httpsFallbackSockets) socket.destroy();
    this.httpsFallbackSockets.clear();
  }

  private httpsControlLevel(): ProjectHttpsControlLevel {
    return this.options.getHttpsControlLevel?.() ?? "weak";
  }

  private hasHttpsFallback(key: string): boolean {
    if (this.httpsControlLevel() !== "weak") return false;
    const expiresAt = this.httpsFallbackExpiry.get(key);
    if (expiresAt === undefined) return false;
    if (expiresAt > Date.now()) return true;
    this.httpsFallbackExpiry.delete(key);
    return false;
  }

  private rememberHttpsFallback(key: string): void {
    this.httpsFallbackExpiry.delete(key);
    this.httpsFallbackExpiry.set(key, Date.now() + HTTPS_FALLBACK_TTL_MS);
    if (this.httpsFallbackExpiry.size > MAX_HTTPS_FALLBACK_ENTRIES) {
      const oldest = this.httpsFallbackExpiry.keys().next().value!;
      this.httpsFallbackExpiry.delete(oldest);
    }
  }

  private shouldUseDomainOnly(target: ProjectProxyConnectTarget, fallbackKey: string): boolean {
    if (this.httpsControlLevel() !== "weak") return false;
    return (
      this.hasHttpsFallback(fallbackKey) ||
      this.options
        .getHttpsDomainOnlyTargets?.()
        ?.some(
          ({ host, port }) => host.toLowerCase() === target.hostname && port === target.port,
        ) === true
    );
  }

  private async handleRequest(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const token = proxyToken(request);
    const credential = token ? this.options.credentials.resolve(token) : null;
    if (!credential) {
      response.setHeader("proxy-authenticate", [
        'Bearer realm="Paseo Project"',
        'Basic realm="Paseo Project"',
      ]);
      writeText(response, 407, "Project proxy authentication required");
      return;
    }
    this.trackBrowserConnection(token, credential, request.socket);

    try {
      const target = new URL(request.url ?? "");
      if (target.protocol !== "http:" && target.protocol !== "https:") {
        writeText(response, 400, "Project proxy requires an absolute HTTP URL");
        return;
      }
      await this.forwardRequest(request, response, credential, target);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeText(response, proxyErrorStatus(error, message), message);
    }
  }

  private async forwardRequest(
    request: IncomingMessage,
    response: ServerResponse,
    credential: ProjectEgressProxyCredentialContext,
    target: URL,
    mode: "plain" | "decrypted" = "plain",
  ): Promise<void> {
    const body = await readRequestBody(request);
    const upstream = await projectFetch(target, {
      ...(credential.workspaceId ? { workspaceId: credential.workspaceId } : {}),
      ...(credential.projectId ? { projectId: credential.projectId } : {}),
      source: credential.source,
      authorize: this.options.authorizer.authorize.bind(this.options.authorizer),
      fetchImplementation: this.secureFetch,
      method: request.method ?? "GET",
      headers: forwardedHeaders(request),
      body: body ? new Uint8Array(body) : undefined,
      recordRequest: mode === "plain" || this.options.isHttpsPathCaptureEnabled?.() === true,
      ...(credential.source === PROJECT_BROWSER_PROXY_SOURCE ? { redirect: "manual" } : {}),
    });
    const responseHeaders: Record<string, string> = {};
    upstream.headers.forEach((value, name) => {
      if (!HOP_BY_HOP_HEADERS.has(name.toLowerCase())) responseHeaders[name] = value;
    });
    const responseBody = Buffer.from(await upstream.arrayBuffer());
    responseHeaders["content-length"] = String(responseBody.length);
    response.writeHead(upstream.status, responseHeaders);
    response.end(responseBody);
  }

  private createPinnedFetch(): typeof fetch {
    return async (input, init) => {
      const url = fetchInputUrl(input);
      const addresses = await (this.options.lookup ?? lookupAll)(url.hostname);
      if (
        addresses.length === 0 ||
        (this.options.isEnforcementEnabled?.() !== false &&
          addresses.some((entry) => isRestrictedProjectProxyAddress(entry.address)))
      ) {
        throw new Error("Project proxy rejected a restricted or private target address");
      }
      const selected = addresses[0]!;
      return this.requestPinnedAddress(url, selected, init);
    };
  }

  private requestPinnedAddress(
    url: URL,
    selected: { address: string; family: number },
    init: RequestInit | undefined,
  ): Promise<Response> {
    return new Promise((resolve, reject) => {
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      headers.host = url.host;
      const requestFn = url.protocol === "https:" ? https.request : http.request;
      const request = requestFn(
        {
          hostname: selected.address,
          family: selected.family,
          port: url.port || (url.protocol === "https:" ? 443 : 80),
          path: `${url.pathname}${url.search}`,
          method: init?.method ?? "GET",
          headers,
          ...(url.protocol === "https:" ? { servername: url.hostname } : {}),
          signal: init?.signal ?? undefined,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let total = 0;
          response.on("data", (chunk) => {
            const buffer = Buffer.from(chunk);
            total += buffer.length;
            if (total > MAX_PROXY_RESPONSE_BYTES) {
              request.destroy(
                new Error(`Project proxy response exceeds ${MAX_PROXY_RESPONSE_BYTES} bytes`),
              );
              return;
            }
            chunks.push(buffer);
          });
          response.once("end", () => {
            try {
              const responseHeaders = new Headers();
              for (const [name, value] of Object.entries(response.headers)) {
                if (Array.isArray(value)) {
                  for (const item of value) responseHeaders.append(name, item);
                } else if (value !== undefined) {
                  responseHeaders.set(name, value);
                }
              }
              const status = response.statusCode ?? 502;
              const bodyless = init?.method === "HEAD" || [204, 205, 304].includes(status);
              resolve(
                new Response(bodyless ? null : Buffer.concat(chunks), {
                  status,
                  statusText: response.statusMessage ?? "",
                  headers: responseHeaders,
                }),
              );
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      request.once("error", reject);
      const body = init?.body;
      if (body instanceof Uint8Array) {
        request.end(body);
      } else if (typeof body === "string") {
        request.end(body);
      } else {
        request.end();
      }
    });
  }

  private async handleConnect(
    request: IncomingMessage,
    clientSocket: Duplex,
    head: Buffer,
  ): Promise<void> {
    const token = proxyToken(request);
    const credential = token ? this.options.credentials.resolve(token) : null;
    if (!credential) {
      clientSocket.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Bearer realm="Paseo Project"\r\nProxy-Authenticate: Basic realm="Paseo Project"\r\nConnection: close\r\n\r\n',
      );
      return;
    }
    this.trackBrowserConnection(token, credential, clientSocket);

    try {
      const target = parseProjectProxyConnectTarget(request.url ?? "");
      const enforce = this.options.isEnforcementEnabled?.();
      const generation = this.httpsFallbackGeneration;
      const fallbackKey = `${token}:${target.authorizationUrl}`;
      const inspect = this.shouldInspectConnect(target, credential, enforce);
      let domainOnly = inspect && this.shouldUseDomainOnly(target, fallbackKey);
      const authorizeConnect = (mode: "inspect" | "domain" | "normal") =>
        authorizeProjectProxyTarget({
          ...(credential.workspaceId ? { workspaceId: credential.workspaceId } : {}),
          ...(credential.projectId ? { projectId: credential.projectId } : {}),
          source: credential.source,
          method: "CONNECT",
          target: request.url ?? "",
          ...(mode === "inspect" && enforce ? { httpsTunnelSetup: true } : {}),
          ...(mode === "domain" ? { httpsDomainOnly: true } : {}),
          authorize: this.options.authorizer.authorize.bind(this.options.authorizer),
        });
      const mode = inspect ? "inspect" : "normal";
      await authorizeConnect(domainOnly ? "domain" : mode);
      const addresses = await (this.options.lookup ?? lookupAll)(target.hostname);
      if (
        addresses.length === 0 ||
        (enforce !== false &&
          addresses.some((entry) => isRestrictedProjectProxyAddress(entry.address)))
      ) {
        throw new Error("Project proxy rejected a restricted or private target address");
      }
      if (inspect && !domainOnly) {
        if (
          this.startMitmTunnel(clientSocket, head, credential, target, { fallbackKey, generation })
        )
          return;
        domainOnly = true;
        await authorizeConnect("domain");
      }
      this.pipeConnectTunnel(
        clientSocket,
        head,
        target.port,
        addresses[0]!,
        domainOnly ? generation : undefined,
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const status = proxyErrorStatus(error, message);
      clientSocket.end(
        `HTTP/1.1 ${status} ${status === 403 ? "Forbidden" : "Bad Gateway"}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
      );
    }
  }

  private pipeConnectTunnel(
    clientSocket: Duplex,
    head: Buffer,
    port: number,
    selected: { address: string; family: number },
    fallbackGeneration: number | undefined,
  ): void {
    const canForward = () =>
      !clientSocket.destroyed &&
      (fallbackGeneration === undefined ||
        (fallbackGeneration === this.httpsFallbackGeneration &&
          this.httpsControlLevel() === "weak"));
    if (!canForward()) {
      clientSocket.destroy();
      return;
    }
    const upstream = (this.options.connect ?? net.connect)({
      host: selected.address,
      port,
      family: selected.family,
    });
    const onError = (error: Error) => {
      if (!clientSocket.destroyed) {
        clientSocket.end(
          `HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(error.message)}\r\n\r\n${error.message}`,
        );
      }
    };
    upstream.once("error", onError);
    clientSocket.once("close", () => upstream.destroy());
    upstream.once("connect", () => {
      upstream.off("error", onError);
      upstream.on("error", () => {});
      if (!canForward()) {
        upstream.destroy();
        clientSocket.destroy();
        return;
      }
      upstream.on("close", () => clientSocket.destroy());
      if (fallbackGeneration !== undefined) {
        this.httpsFallbackSockets.add(clientSocket);
        clientSocket.once("close", () => this.httpsFallbackSockets.delete(clientSocket));
      }
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length > 0) upstream.write(head);
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
  }

  private shouldInspectConnect(
    target: ProjectProxyConnectTarget,
    credential: ProjectEgressProxyCredentialContext,
    enforce: boolean | undefined,
  ): boolean {
    if (!this.options.mitmCa) return false;
    if (enforce === true) return true;
    return (
      target.port !== 80 &&
      credential.trustsHttpsInspectionCa === true &&
      this.options.isHttpsPathCaptureEnabled?.() === true
    );
  }

  // Returns false only when TLS setup failed before sending any bytes and weak control permits
  // retrying the current CONNECT with domain authorization.
  private startMitmTunnel(
    clientSocket: Duplex,
    head: Buffer,
    credential: ProjectEgressProxyCredentialContext,
    target: ProjectProxyConnectTarget,
    { fallbackKey, generation }: { fallbackKey: string; generation: number },
  ): boolean {
    if (clientSocket.destroyed) return true;
    const startedAt = Date.now();
    const reportFailure = (error: NodeJS.ErrnoException) => {
      const controlLevel = this.httpsControlLevel();
      if (controlLevel === "weak" && generation === this.httpsFallbackGeneration) {
        this.rememberHttpsFallback(fallbackKey);
      }
      this.options.onHttpsHandshakeFailure?.({
        destination: target.authorizationUrl,
        workspaceId: credential.workspaceId,
        projectId: credential.projectId,
        source: credential.source,
        code: error.code ?? "TLS_HANDSHAKE_FAILED",
        controlLevel,
        durationMs: Date.now() - startedAt,
      });
    };
    let tlsServer: tls.Server;
    try {
      tlsServer = this.createMitmTunnel(credential, target, reportFailure);
    } catch (error) {
      reportFailure(error instanceof Error ? error : new Error(String(error)));
      if (generation !== this.httpsFallbackGeneration || !this.hasHttpsFallback(fallbackKey)) {
        throw error;
      }
      return false;
    }
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    if (head.length > 0) clientSocket.unshift(head);
    tlsServer.emit("connection", clientSocket);
    return true;
  }

  /**
   * MITM 分支：CONNECT 后终结客户端 TLS（用目标主机叶子证书），解密得到明文 HTTP，
   * 再按完整 URL（含 path）授权并转发到上游真实 TLS。
   */
  private createMitmTunnel(
    credential: ProjectEgressProxyCredentialContext,
    target: ProjectProxyConnectTarget,
    onFailure: (error: NodeJS.ErrnoException) => void,
  ): tls.Server {
    const leaf = this.getMitmLeaf(target.hostname);

    const tlsServer = tls.createServer(
      { key: leaf.keyPem, cert: leaf.certPem, handshakeTimeout: HTTPS_HANDSHAKE_TIMEOUT_MS },
      (cleartext) => {
        const httpServer = http.createServer((request, response) => {
          void this.handleDecryptedRequest(request, response, credential, target);
        });
        httpServer.on("clientError", (_error, socket) => socket.destroy());
        httpServer.emit("connection", cleartext);
      },
    );
    tlsServer.once("tlsClientError", (error: NodeJS.ErrnoException, socket) => {
      // After replying with our certificate, only a fresh CONNECT can go opaque.
      onFailure(error);
      socket.destroy();
    });
    return tlsServer;
  }

  private getMitmLeaf(host: string): MitmLeafCertificate {
    const cached = this.mitmLeafCache.get(host);
    if (cached) return cached;
    const ca = this.options.mitmCa;
    if (!ca) throw new Error("MITM CA is not configured");
    const leaf = signMitmLeafCertificate(ca, host, net.isIP(host) !== 0);
    this.mitmLeafCache.set(host, leaf);
    return leaf;
  }

  private async handleDecryptedRequest(
    request: IncomingMessage,
    response: ServerResponse,
    credential: ProjectEgressProxyCredentialContext,
    target: ProjectProxyConnectTarget,
  ): Promise<void> {
    try {
      const url = new URL(target.authorizationUrl);
      const originForm = request.url ?? "/";
      if (!originForm.startsWith("/")) throw new Error("Expected an origin-form HTTPS request");
      // Keep the tunnel authority fixed, including IPv6 brackets and default ports.
      const requestUrl = new URL(`https://${url.hostname}:${target.port}${originForm}`);
      await this.forwardRequest(request, response, credential, requestUrl, "decrypted");
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      writeText(response, proxyErrorStatus(error, message), message);
    }
  }
}
