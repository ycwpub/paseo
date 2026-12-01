import http, { type IncomingMessage, type ServerResponse } from "node:http";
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
  createAsyncMitmLeafSigner,
  MitmLeafCache,
  type MitmCertificateAuthority,
  type MitmLeafCertificate,
} from "./project-mitm-ca.js";
import {
  hopByHopHeaders,
  PROXY_UPSTREAM_TIMEOUT_MS,
  requestPinnedAddress,
  sendProxyResponse,
} from "./project-proxy-http-transport.js";
import {
  authorizeProjectProxyTarget,
  isRestrictedProjectProxyAddress,
  parseProjectProxyConnectTarget,
  type ProjectProxyConnectTarget,
} from "./project-egress-proxy-policy.js";
import {
  parseProjectProxyAuthority,
  parseProjectProxyRequestTarget,
  projectProxyUrlAuthority,
  ProjectProxyRequestTargetError,
  validateProjectProxyHost,
} from "./project-proxy-request-target.js";

const MAX_REQUEST_BODY_BYTES = 16 * 1024 * 1024;
const HTTPS_HANDSHAKE_TIMEOUT_MS = 10_000;
const HTTPS_FALLBACK_TTL_MS = 60_000;
const HTTPS_FALLBACK_MAX_LIFETIME_MS = 5 * 60_000;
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
  authorizer: Pick<ProjectCallAuthorizer, "authorize"> &
    Partial<Pick<ProjectCallAuthorizer, "recordProxyRejection">>;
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
  resolveWorkspaceProjectId?: (workspaceId: string) => Promise<string | undefined>;
  onHttpsHandshakeFailure?: (failure: ProjectHttpsHandshakeFailure) => void;
  managedModelGateway?: ManagedModelGateway;
  /** Terminates TLS for HTTPS rule evaluation or path capture. */
  mitmCa?: MitmCertificateAuthority;
}

async function lookupAll(hostname: string): Promise<Array<{ address: string; family: number }>> {
  return dnsLookup(hostname, { all: true, verbatim: true });
}

function selectUpstreamAddress(
  addresses: Array<{ address: string; family: number }>,
  enforce: boolean | undefined,
): { address: string; family: number } {
  if (
    addresses.length === 0 ||
    (enforce !== false && addresses.some((entry) => isRestrictedProjectProxyAddress(entry.address)))
  ) {
    throw new Error("Project proxy rejected a restricted or private target address");
  }
  return addresses[0]!;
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
  const excluded = hopByHopHeaders(request.headers.connection);
  for (const [name, rawValue] of Object.entries(request.headers)) {
    if (excluded.has(name.toLowerCase()) || rawValue === undefined) continue;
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

function proxyErrorStatus(error: unknown, message: string): 400 | 403 | 421 | 502 {
  if (error instanceof ProjectProxyRequestTargetError) return error.status;
  return (error instanceof Error &&
    "code" in error &&
    error.code === "PROJECT_PERMISSION_DENIED") ||
    message.includes("PROJECT_PERMISSION_DENIED")
    ? 403
    : 502;
}

function respondToProxyError(response: ServerResponse, error: unknown): void {
  if (response.destroyed) return;
  if (response.headersSent) {
    response.destroy();
    return;
  }
  const message = error instanceof Error ? error.message : String(error);
  writeText(response, proxyErrorStatus(error, message), message);
}

export class ProjectEgressProxyServer {
  private readonly server: http.Server;
  private readonly host: string;
  private readonly port: number;
  private readonly options: ProjectEgressProxyServerOptions;
  private address: ProjectEgressProxyAddress | null = null;
  private readonly secureFetch: typeof fetch;
  private readonly mitmLeafCache?: MitmLeafCache;
  private readonly httpsFallbackExpiry = new Map<string, number>();
  private readonly connectSockets = new Set<Duplex>();
  private readonly opaqueTunnels = new Map<Duplex, { projectId?: string; fallback: boolean }>();
  private readonly browserConnections = new Map<string, Set<Duplex>>();
  private httpsFallbackGeneration = 0;
  private opaqueTunnelGeneration = 0;
  private starting: Promise<ProjectEgressProxyAddress> | null = null;

  public constructor(options: ProjectEgressProxyServerOptions) {
    this.options = options;
    this.host = options.host ?? "127.0.0.1";
    this.port = options.port ?? 0;
    this.secureFetch = options.fetchImplementation ?? this.createPinnedFetch();
    if (options.mitmCa) {
      const sign = createAsyncMitmLeafSigner(options.mitmCa);
      this.mitmLeafCache = new MitmLeafCache((host) => sign(host, net.isIP(host) !== 0));
    }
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
    this.revokeOpaqueTunnels();
    for (const socket of this.connectSockets) socket.destroy();
    this.connectSockets.clear();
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
    for (const [socket, tunnel] of this.opaqueTunnels) {
      if (tunnel.fallback) socket.destroy();
    }
  }

  public revokeOpaqueTunnels(projectId?: string): void {
    // Fence in-flight CONNECT authorizations as well as connections already tracked.
    this.opaqueTunnelGeneration++;
    for (const [socket, tunnel] of this.opaqueTunnels) {
      if (!projectId || !tunnel.projectId || tunnel.projectId === projectId) socket.destroy();
    }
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
      const target = parseProjectProxyRequestTarget(request.url ?? "", {
        enforcePath: this.options.isEnforcementEnabled?.() === true,
      });
      await this.forwardRequest(request, response, credential, target.url);
    } catch (error) {
      await this.recordTargetRejection(credential, error);
      respondToProxyError(response, error);
    }
  }

  private async recordTargetRejection(
    credential: ProjectEgressProxyCredentialContext,
    error: unknown,
  ): Promise<void> {
    if (!(error instanceof ProjectProxyRequestTargetError) || !error.destination) return;
    // Recording cannot turn a rejected request into an upstream attempt or unhandled rejection.
    await this.options.authorizer
      .recordProxyRejection?.({
        workspaceId: credential.workspaceId,
        projectId: credential.projectId,
        source: credential.source,
        destination: error.destination,
        code: error.code,
      })
      .catch(() => {});
  }

  private async forwardRequest(
    request: IncomingMessage,
    response: ServerResponse,
    credential: ProjectEgressProxyCredentialContext,
    target: URL,
    mode: "plain" | "decrypted" = "plain",
  ): Promise<void> {
    const controller = new AbortController();
    const cancelOnDisconnect = () => {
      if (!response.writableFinished) controller.abort();
    };
    response.once("close", cancelOnDisconnect);
    let timer: NodeJS.Timeout | undefined;
    try {
      const body = await readRequestBody(request);
      if (response.destroyed) return;
      timer = setTimeout(() => {
        controller.abort(
          new Error("Project proxy timed out waiting for upstream response headers"),
        );
      }, PROXY_UPSTREAM_TIMEOUT_MS);
      timer.unref();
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
        auditDeniedOriginOnly: mode === "decrypted",
        // The next URL is a separate client request and will be authorized on entry.
        redirect: "manual",
        signal: controller.signal,
      });
      clearTimeout(timer);
      controller.signal.throwIfAborted();
      await sendProxyResponse(response, upstream, controller.signal);
    } finally {
      clearTimeout(timer);
      response.off("close", cancelOnDisconnect);
    }
  }

  private createPinnedFetch(): typeof fetch {
    return async (input, init) => {
      const url = fetchInputUrl(input);
      init?.signal?.throwIfAborted();
      const { hostname } = projectProxyUrlAuthority(url);
      const addresses = await this.lookupTarget(hostname);
      init?.signal?.throwIfAborted();
      const address = selectUpstreamAddress(addresses, this.options.isEnforcementEnabled?.());
      return requestPinnedAddress(url, address, init);
    };
  }

  private async lookupTarget(
    hostname: string,
  ): Promise<Array<{ address: string; family: number }>> {
    const family = net.isIP(hostname);
    if (family && !this.options.lookup) return [{ address: hostname, family }];
    return (this.options.lookup ?? lookupAll)(hostname);
  }

  private async handleConnect(
    request: IncomingMessage,
    clientSocket: Duplex,
    head: Buffer,
  ): Promise<void> {
    this.connectSockets.add(clientSocket);
    clientSocket.once("close", () => this.connectSockets.delete(clientSocket));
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
      const authority = request.url ?? "";
      const target = parseProjectProxyConnectTarget(authority);
      const parsedTarget = parseProjectProxyRequestTarget(target.authorizationUrl);
      validateProjectProxyHost(this.requestHostHeaders(request), parsedTarget);
      const enforce = this.options.isEnforcementEnabled?.();
      const generation = this.httpsFallbackGeneration;
      const opaqueGeneration = this.opaqueTunnelGeneration;
      const fallbackKey = `${token}:${target.authorizationUrl}`;
      const inspect = this.shouldInspectConnect(target, credential, enforce);
      let domainOnly = inspect && this.shouldUseDomainOnly(target, fallbackKey);
      const authorizeConnect = (mode: "inspect" | "domain" | "normal") =>
        authorizeProjectProxyTarget({
          ...(credential.workspaceId ? { workspaceId: credential.workspaceId } : {}),
          ...(credential.projectId ? { projectId: credential.projectId } : {}),
          source: credential.source,
          method: "CONNECT",
          target: authority,
          ...(mode === "inspect" && enforce ? { httpsTunnelSetup: true } : {}),
          ...(mode === "domain" ? { httpsDomainOnly: true } : {}),
          authorize: this.options.authorizer.authorize.bind(this.options.authorizer),
        });
      const mode = inspect ? "inspect" : "normal";
      await authorizeConnect(domainOnly ? "domain" : mode);
      const addresses = await this.lookupTarget(target.hostname);
      const address = selectUpstreamAddress(addresses, enforce);
      if (inspect && !domainOnly) {
        if (
          await this.startMitmTunnel(clientSocket, head, credential, target, {
            fallbackKey,
            generation,
          })
        )
          return;
        domainOnly = true;
        await authorizeConnect("domain");
      }
      const projectId =
        credential.projectId ??
        (credential.workspaceId
          ? await this.options.resolveWorkspaceProjectId?.(credential.workspaceId)
          : undefined);
      this.pipeConnectTunnel(clientSocket, head, target.port, address, {
        projectId,
        opaqueGeneration,
        fallbackGeneration: domainOnly ? generation : undefined,
      });
    } catch (error) {
      await this.recordTargetRejection(credential, error);
      if (clientSocket.destroyed) return;
      const message = error instanceof Error ? error.message : String(error);
      const status = proxyErrorStatus(error, message);
      clientSocket.end(
        `HTTP/1.1 ${status} ${http.STATUS_CODES[status]}\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(message)}\r\n\r\n${message}`,
      );
    }
  }

  private pipeConnectTunnel(
    clientSocket: Duplex,
    head: Buffer,
    port: number,
    selected: { address: string; family: number },
    {
      projectId,
      opaqueGeneration,
      fallbackGeneration,
    }: { projectId?: string; opaqueGeneration: number; fallbackGeneration?: number },
  ): void {
    const canForward = () =>
      !clientSocket.destroyed &&
      opaqueGeneration === this.opaqueTunnelGeneration &&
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
    const fallback = fallbackGeneration !== undefined;
    this.opaqueTunnels.set(clientSocket, { projectId, fallback });
    const connectTimer = setTimeout(() => {
      upstream.destroy(new Error("Project proxy timed out connecting to upstream"));
    }, PROXY_UPSTREAM_TIMEOUT_MS);
    connectTimer.unref();
    let lifetime: NodeJS.Timeout | undefined;
    const onError = (error: Error) => {
      if (!clientSocket.destroyed) {
        clientSocket.end(
          `HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nContent-Length: ${Buffer.byteLength(error.message)}\r\n\r\n${error.message}`,
        );
      }
    };
    upstream.once("error", onError);
    upstream.once("close", () => clearTimeout(connectTimer));
    clientSocket.once("close", () => {
      this.opaqueTunnels.delete(clientSocket);
      clearTimeout(connectTimer);
      clearTimeout(lifetime);
      upstream.destroy();
    });
    upstream.once("connect", () => {
      clearTimeout(connectTimer);
      upstream.off("error", onError);
      upstream.on("error", () => {});
      if (!canForward()) {
        upstream.destroy();
        clientSocket.destroy();
        return;
      }
      upstream.on("close", () => clientSocket.destroy());
      if (fallback) {
        lifetime = setTimeout(() => clientSocket.destroy(), HTTPS_FALLBACK_MAX_LIFETIME_MS);
        lifetime.unref();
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
    if (!this.mitmLeafCache) return false;
    if (enforce === true) return true;
    return (
      target.port !== 80 &&
      credential.trustsHttpsInspectionCa === true &&
      this.options.isHttpsPathCaptureEnabled?.() === true
    );
  }

  // Returns false only when TLS setup failed before sending any bytes and weak control permits
  // retrying the current CONNECT with domain authorization.
  private async startMitmTunnel(
    clientSocket: Duplex,
    head: Buffer,
    credential: ProjectEgressProxyCredentialContext,
    target: ProjectProxyConnectTarget,
    { fallbackKey, generation }: { fallbackKey: string; generation: number },
  ): Promise<boolean> {
    if (clientSocket.destroyed) return true;
    const startedAt = Date.now();
    const reportFailure = (error: NodeJS.ErrnoException, allowFallback = true) => {
      const controlLevel = this.httpsControlLevel();
      if (allowFallback && controlLevel === "weak" && generation === this.httpsFallbackGeneration) {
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
      if (error instanceof ProjectProxyRequestTargetError) {
        void this.recordTargetRejection(credential, error);
      }
    };
    let leaf: MitmLeafCertificate;
    try {
      leaf = await this.mitmLeafCache!.get(target.hostname);
    } catch (error) {
      // A local signing error or full queue is not evidence of client incompatibility.
      reportFailure(error instanceof Error ? error : new Error(String(error)), false);
      throw error;
    }
    if (clientSocket.destroyed) return true;
    let tlsServer: tls.Server;
    try {
      tlsServer = this.createMitmTunnel(credential, target, leaf, reportFailure);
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
    leaf: MitmLeafCertificate,
    onFailure: (error: NodeJS.ErrnoException, allowFallback?: boolean) => void,
  ): tls.Server {
    const secureContext = tls.createSecureContext({ key: leaf.keyPem, cert: leaf.certPem });
    const tlsServer = tls.createServer(
      {
        key: leaf.keyPem,
        cert: leaf.certPem,
        handshakeTimeout: HTTPS_HANDSHAKE_TIMEOUT_MS,
        SNICallback: (servername, callback) => {
          try {
            if (
              /[:[\]]/u.test(servername) ||
              parseProjectProxyAuthority(servername, "https:").hostname !== target.hostname
            ) {
              throw new Error("mismatch");
            }
            callback(null, secureContext);
          } catch {
            callback(
              new ProjectProxyRequestTargetError(
                "PROJECT_PROXY_SNI_MISMATCH",
                421,
                target.authorizationUrl,
              ),
            );
          }
        },
      },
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
      onFailure(error, !(error instanceof ProjectProxyRequestTargetError));
      socket.destroy();
    });
    return tlsServer;
  }

  private async handleDecryptedRequest(
    request: IncomingMessage,
    response: ServerResponse,
    credential: ProjectEgressProxyCredentialContext,
    target: ProjectProxyConnectTarget,
  ): Promise<void> {
    try {
      const origin = new URL(target.authorizationUrl);
      origin.protocol = "https:";
      origin.port = String(target.port);
      const requestTarget = parseProjectProxyRequestTarget(request.url ?? "", {
        origin: origin.origin,
        enforcePath: this.options.isEnforcementEnabled?.() === true,
      });
      validateProjectProxyHost(this.requestHostHeaders(request), requestTarget);
      await this.forwardRequest(request, response, credential, requestTarget.url, "decrypted");
    } catch (error) {
      await this.recordTargetRejection(credential, error);
      respondToProxyError(response, error);
    }
  }

  private requestHostHeaders(request: IncomingMessage): string[] {
    const hosts: string[] = [];
    for (let index = 0; index < request.rawHeaders.length; index += 2) {
      if (request.rawHeaders[index]?.toLowerCase() === "host")
        hosts.push(request.rawHeaders[index + 1]!);
    }
    return hosts;
  }
}
