import { createHash, randomUUID, X509Certificate } from "node:crypto";
import { isIP } from "node:net";
import { rm } from "node:fs/promises";
import path from "node:path";
import type { App, FromPartitionOptions, Session, WebContents } from "electron";
import { DaemonClient } from "@getpaseo/client";
import { WebSocket } from "ws";
import type { DesktopDaemonStatus } from "../daemon/daemon-manager.js";
import {
  DEFAULT_BROWSER_PROFILE_SLUG,
  isNamedBrowserProfileSlug,
  PASEO_BROWSER_PROFILE_PARTITION,
  parseBrowserPartition,
} from "./browser-partition.js";
import { listBrowserPartitionDirectories } from "./browser-profile.js";

const LOCAL_PROXY_HOST = "127.0.0.1";
const POLICY_UNAVAILABLE =
  "This workspace has no local browser proxy. Browser egress is unavailable.";

export function localBrowserDaemonTarget(listen: string): { url: string; socketPath?: string } {
  const ipc = /^(?:unix|pipe):\/\/(.+)$/u.exec(listen);
  if (ipc?.[1] || listen.startsWith("\\\\.\\pipe\\")) {
    return { url: "ws://localhost/ws", socketPath: ipc?.[1] ?? listen };
  }
  const tcp = /^(?:tcp:\/\/)?(127\.0\.0\.1|0\.0\.0\.0|\[::1\]|\[::\]|localhost):(\d+)$/u.exec(
    listen,
  );
  const port = Number(tcp?.[2]);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("Browser proxy requires a local daemon endpoint.");
  }
  const host = tcp?.[1]?.startsWith("[") ? "[::1]" : LOCAL_PROXY_HOST;
  return { url: `ws://${host}:${port}/ws` };
}

function certificateIsCurrent(certificate: X509Certificate): boolean {
  const now = Date.now();
  return now >= Date.parse(certificate.validFrom) && now <= Date.parse(certificate.validTo);
}

function installCertificateVerification(session: Session, caPem?: string): void {
  const ca = caPem ? new X509Certificate(caPem) : null;
  if (ca && !ca.ca) throw new Error("Invalid Host browser proxy CA.");
  session.setCertificateVerifyProc(({ hostname, certificate }, callback) => {
    try {
      const leaf = new X509Certificate(certificate.data);
      const host = hostname.replace(/^\[|\]$/gu, "");
      if (
        ca &&
        !leaf.ca &&
        certificateIsCurrent(ca) &&
        certificateIsCurrent(leaf) &&
        leaf.checkIssued(ca) &&
        leaf.verify(ca.publicKey) &&
        (isIP(host) ? leaf.checkIP(host) : leaf.checkHost(host, { subject: "never" }))
      ) {
        callback(0);
        return;
      }
    } catch {
      // Ignore invalid certificate data and keep Chromium's default verification.
    }
    callback(-3);
  });
}

interface BrowserEgressOptions {
  app: App;
  fromPartition(partition: string, options: FromPartitionOptions): Session;
  resolveLocalDaemon(): Promise<DesktopDaemonStatus>;
}

interface BrowserIdentity {
  serverId: string;
  workspaceId: string;
  browserId: string;
  partition?: string;
}

function browserProfileIdentity(input: BrowserIdentity): {
  partition: string;
  profileSlug: string;
} {
  const partition = input.partition ?? PASEO_BROWSER_PROFILE_PARTITION;
  const parsed = parseBrowserPartition(partition);
  if (!parsed) throw new Error("Invalid browser profile partition");
  return { partition, profileSlug: parsed.profileSlug };
}

function managedBrowserPartition(input: BrowserIdentity): string {
  const { partition, profileSlug } = browserProfileIdentity(input);
  const scope = [input.serverId, input.workspaceId];
  // Preserve the existing default profile hash. Named profiles remain discoverable on disk.
  if (profileSlug !== DEFAULT_BROWSER_PROFILE_SLUG) scope.push(partition);
  const hash = createHash("sha256").update(JSON.stringify(scope)).digest("hex");
  return `persist:paseo-browser-managed-${hash}${
    profileSlug === DEFAULT_BROWSER_PROFILE_SLUG ? "" : `-profile-${profileSlug}`
  }`;
}

export function managedBrowserProfileSlug(partition: unknown): string | null {
  if (typeof partition !== "string") return null;
  const match = /^persist:paseo-browser-managed-[0-9a-f]{64}(?:-profile-(.+))?$/u.exec(partition);
  if (!match) return null;
  if (match[1] === undefined) return DEFAULT_BROWSER_PROFILE_SLUG;
  return isNamedBrowserProfileSlug(match[1]) ? match[1] : null;
}

export async function deleteManagedBrowserProfilePartitions(
  userData: string,
  slug: string,
): Promise<void> {
  if (!isNamedBrowserProfileSlug(slug)) throw new Error("Invalid named browser profile");
  const directories = await listBrowserPartitionDirectories(userData);
  await Promise.all(
    directories
      .filter((name) => managedBrowserProfileSlug(`persist:${name}`) === slug)
      .map((name) => rm(path.join(userData, "Partitions", name), { recursive: true, force: true })),
  );
}

interface Binding {
  partition: string;
  serverId: string;
  workspaceId: string;
  profileSlug: string;
  owners: Map<number, Set<string>>;
  session: Session;
  live: boolean;
  client?: DaemonClient;
  credential?: { port: number; token: string };
  ready?: Promise<void>;
}

export class BrowserEgressSessions {
  private readonly bindings = new Map<string, Binding>();
  private readonly sessions = new Map<Session, Binding>();

  constructor(private readonly options: BrowserEgressOptions) {
    this.options.app.on("login", (event, contents, _details, auth, callback) => {
      const binding = contents ? this.sessions.get(contents.session) : undefined;
      if (!binding || !auth.isProxy) return;
      event.preventDefault();
      if (
        !binding.live ||
        !binding.credential ||
        auth.host !== LOCAL_PROXY_HOST ||
        auth.port !== binding.credential.port
      ) {
        callback();
        return;
      }
      callback("paseo", binding.credential.token);
    });
  }

  async prepare(owner: WebContents, input: BrowserIdentity): Promise<string> {
    const partition = managedBrowserPartition(input);
    for (const previous of this.bindings.values()) {
      if (previous.partition === partition) continue;
      const owned = previous.owners.get(owner.id);
      if (!owned?.delete(input.browserId)) continue;
      if (!owned.size) previous.owners.delete(owner.id);
      if (!previous.owners.size) this.dispose(previous);
    }
    let binding = this.bindings.get(partition);
    if (!binding) {
      if (this.bindings.size >= 64) throw new Error(POLICY_UNAVAILABLE);
      // Repeated requests must re-enter the proxy after a policy change. A
      // persistent partition still keeps cookies and site storage.
      const session = this.options.fromPartition(partition, { cache: false });
      binding = {
        partition,
        serverId: input.serverId,
        workspaceId: input.workspaceId,
        profileSlug: browserProfileIdentity(input).profileSlug,
        owners: new Map(),
        session,
        live: false,
      };
      const current = binding;
      session.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, ({ url }, callback) => {
        callback({ cancel: !current.live || /^wss?:/iu.test(url) });
      });
      this.bindings.set(partition, binding);
      this.sessions.set(session, binding);
      binding.ready = this.connect(binding, input.serverId).catch((error: unknown) => {
        this.dispose(binding!);
        throw error;
      });
    }
    const browsers = binding.owners.get(owner.id) ?? new Set<string>();
    browsers.add(input.browserId);
    binding.owners.set(owner.id, browsers);
    await binding.ready;
    if (
      owner.isDestroyed() ||
      !binding.live ||
      !binding.owners.get(owner.id)?.has(input.browserId)
    ) {
      throw new Error(POLICY_UNAVAILABLE);
    }
    return partition;
  }

  canAttach(ownerId: number, partition?: string): boolean {
    if (!partition) return false;
    const binding = this.bindings.get(partition);
    return binding?.live === true && binding.owners.has(ownerId);
  }

  getRegisteredSession(
    ownerId: number,
    identity: { browserId: string; serverId: string; workspaceId: string; partition?: string },
  ): Session | null {
    for (const binding of this.bindings.values()) {
      if (
        binding.live &&
        binding.serverId === identity.serverId &&
        binding.workspaceId === identity.workspaceId &&
        (identity.partition === undefined || binding.partition === identity.partition) &&
        binding.owners.get(ownerId)?.has(identity.browserId)
      ) {
        return binding.session;
      }
    }
    return null;
  }

  listSessions(slug?: string, directories: readonly string[] = []): Session[] {
    if (
      slug !== undefined &&
      slug !== DEFAULT_BROWSER_PROFILE_SLUG &&
      !isNamedBrowserProfileSlug(slug)
    )
      throw new Error("Invalid browser profile");
    const sessions = new Set(
      [...this.bindings.values()]
        .filter((binding) => slug === undefined || binding.profileSlug === slug)
        .map((binding) => binding.session),
    );
    for (const name of directories) {
      const partition = `persist:${name}`;
      const profileSlug = managedBrowserProfileSlug(partition);
      if (profileSlug !== null && (slug === undefined || profileSlug === slug)) {
        sessions.add(this.options.fromPartition(partition, { cache: false }));
      }
    }
    return [...sessions];
  }

  releaseProfile(slug: string): void {
    if (slug !== DEFAULT_BROWSER_PROFILE_SLUG && !isNamedBrowserProfileSlug(slug))
      throw new Error("Invalid browser profile");
    for (const binding of this.bindings.values()) {
      if (binding.profileSlug === slug) this.dispose(binding);
    }
  }

  release(ownerId: number, browserId?: string): void {
    for (const binding of this.bindings.values()) {
      const owned = binding.owners.get(ownerId);
      if (!owned) continue;
      if (browserId) owned.delete(browserId);
      if (!browserId || !owned.size) binding.owners.delete(ownerId);
      if (!binding.owners.size) this.dispose(binding);
    }
  }

  private async connect(binding: Binding, serverId: string): Promise<void> {
    const daemon = await this.options.resolveLocalDaemon();
    if (!daemon.listen || !daemon.pid || daemon.serverId !== serverId) {
      throw new Error(POLICY_UNAVAILABLE);
    }
    if (this.bindings.get(binding.partition) !== binding) throw new Error(POLICY_UNAVAILABLE);
    const target = localBrowserDaemonTarget(daemon.listen);
    const client = new DaemonClient({
      url: target.url,
      clientId: `desktop-browser-${randomUUID()}`,
      clientType: "cli",
      password: process.env.PASEO_PASSWORD,
      connectTimeoutMs: 5_000,
      reconnect: { enabled: false },
      webSocketFactory: (url, config) =>
        new WebSocket(url, config?.protocols, {
          headers: config?.headers,
          socketPath: target.socketPath,
        }) as unknown as ReturnType<
          NonNullable<ConstructorParameters<typeof DaemonClient>[0]["webSocketFactory"]>
        >,
    });
    binding.client = client;
    client.subscribeConnectionStatus((state) => {
      if (state.status === "disconnected" || state.status === "disposed") this.dispose(binding);
    });
    await client.connect();
    if (this.bindings.get(binding.partition) !== binding) throw new Error(POLICY_UNAVAILABLE);
    const status = await client.getDaemonStatus({ timeout: 5_000 });
    if (
      status.serverId !== serverId ||
      (status.pid !== daemon.pid && status.supervisorPid !== daemon.pid)
    )
      throw new Error(POLICY_UNAVAILABLE);
    if (this.bindings.get(binding.partition) !== binding) throw new Error(POLICY_UNAVAILABLE);
    const lease = await client.openBrowserProxyLease(binding.workspaceId);
    if (this.bindings.get(binding.partition) !== binding) {
      await client.releaseBrowserProxyLease(lease.token).catch(() => {});
      throw new Error(POLICY_UNAVAILABLE);
    }
    binding.credential = lease;
    installCertificateVerification(binding.session, lease.caPem);
    await binding.session.setProxy({
      mode: "fixed_servers",
      proxyRules: `http://${LOCAL_PROXY_HOST}:${lease.port}`,
      proxyBypassRules: "<-loopback>",
    });
    await binding.session.closeAllConnections();
    if (this.bindings.get(binding.partition) !== binding) throw new Error(POLICY_UNAVAILABLE);
    binding.live = true;
  }

  private dispose(binding: Binding): void {
    if (this.bindings.get(binding.partition) !== binding) return;
    binding.live = false;
    this.bindings.delete(binding.partition);
    this.sessions.delete(binding.session);
    const client = binding.client;
    const token = binding.credential?.token;
    binding.credential = undefined;
    void binding.session.closeAllConnections().catch(() => {});
    if (client) {
      const closing =
        token && client.getConnectionState().status === "connected"
          ? client.releaseBrowserProxyLease(token).catch(() => {})
          : Promise.resolve();
      void closing.finally(() => client.close()).catch(() => {});
    }
  }
}
