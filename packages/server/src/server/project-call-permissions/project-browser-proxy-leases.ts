import type { ProjectEgressProxyCredentials } from "./project-egress-proxy-credentials.js";
import type { ProjectEgressProxyServer } from "./project-egress-proxy-server.js";
import type { WorkspaceActivityRunner } from "../workspace-activity-operations.js";

const MAX_BROWSER_PROXY_LEASES = 256;
const MAX_BROWSER_PROXY_LEASES_PER_CLIENT = 32;

export const PROJECT_BROWSER_PROXY_SOURCE = "paseo_browser";

interface Options {
  runWorkspaceActivity?: WorkspaceActivityRunner;
  credentials: Pick<ProjectEgressProxyCredentials, "issue" | "remainingTtlMs" | "revoke">;
  proxy: Pick<ProjectEgressProxyServer, "start" | "closeConnections">;
  getWorkspace(
    workspaceId: string,
  ): Promise<{ projectId: string; archivedAt?: string | null } | null>;
  publicCaPem?: string;
}

interface Lease {
  workspaceId: string;
  onRevoke?: () => void;
  expiryTimer?: NodeJS.Timeout;
}

export class ProjectBrowserProxyLeases {
  private readonly owners = new Map<object, Map<string, Lease>>();
  private readonly pending = new Set<{ workspaceId: string; revoked: boolean }>();
  private readonly disconnected = new WeakSet<object>();
  private size = 0;

  constructor(private readonly options: Options) {}

  async open(owner: object, workspaceId: string, onRevoke?: () => void) {
    const run = () => this.openLease(owner, workspaceId, onRevoke);
    return this.options.runWorkspaceActivity
      ? this.options.runWorkspaceActivity(workspaceId, run)
      : run();
  }

  private async openLease(owner: object, workspaceId: string, onRevoke?: () => void) {
    if (this.disconnected.has(owner)) throw new Error("Browser Host disconnected");
    if (this.size + this.pending.size >= MAX_BROWSER_PROXY_LEASES) {
      throw new Error("Browser proxy lease limit reached");
    }
    const pending = { workspaceId, revoked: false };
    this.pending.add(pending);
    try {
      const workspace = await this.options.getWorkspace(workspaceId);
      if (this.disconnected.has(owner)) throw new Error("Browser Host disconnected");
      if (pending.revoked || !workspace || workspace.archivedAt) {
        throw new Error("Workspace is unavailable");
      }
      const { port } = await this.options.proxy.start();
      if (this.disconnected.has(owner)) throw new Error("Browser Host disconnected");
      if (pending.revoked) throw new Error("Workspace is unavailable");

      const leases = this.owners.get(owner) ?? new Map<string, Lease>();
      if (leases.size >= MAX_BROWSER_PROXY_LEASES_PER_CLIENT) {
        throw new Error("Browser proxy lease limit reached");
      }
      const { publicCaPem, credentials } = this.options;
      const { token } = credentials.issue({
        workspaceId,
        source: PROJECT_BROWSER_PROXY_SOURCE,
        ...(publicCaPem ? { trustsHttpsInspectionCa: true } : {}),
      });
      const lease = { workspaceId, onRevoke };
      leases.set(token, lease);
      this.owners.set(owner, leases);
      this.size++;
      this.scheduleExpiry(owner, token, lease);
      return {
        projectId: workspace.projectId,
        port,
        token,
        ...(publicCaPem ? { caPem: publicCaPem } : {}),
      };
    } finally {
      this.pending.delete(pending);
    }
  }

  release(owner: object, token: string): boolean {
    const leases = this.owners.get(owner);
    const lease = leases?.get(token);
    if (!lease || !leases) return false;
    clearTimeout(lease.expiryTimer);
    leases.delete(token);
    if (leases.size === 0) this.owners.delete(owner);
    this.size--;
    this.options.credentials.revoke(token);
    this.options.proxy.closeConnections(token);
    return true;
  }

  close(owner: object): void {
    this.disconnected.add(owner);
    for (const token of this.owners.get(owner)?.keys() ?? []) this.release(owner, token);
  }

  hasWorkspace(workspaceId: string): boolean {
    return (
      [...this.pending].some((entry) => entry.workspaceId === workspaceId && !entry.revoked) ||
      [...this.owners.values()].some((leases) =>
        [...leases.values()].some((lease) => lease.workspaceId === workspaceId),
      )
    );
  }

  revokeWorkspace(workspaceId: string): void {
    for (const pending of this.pending) {
      if (pending.workspaceId === workspaceId) pending.revoked = true;
    }
    for (const [owner, leases] of this.owners) {
      for (const [token, lease] of leases) {
        if (lease.workspaceId === workspaceId) this.revoke(owner, token, lease);
      }
    }
  }

  private revoke(owner: object, token: string, lease: Lease): void {
    if (this.release(owner, token)) lease.onRevoke?.();
  }

  private scheduleExpiry(owner: object, token: string, lease: Lease): void {
    const remaining = this.options.credentials.remainingTtlMs(token);
    if (remaining <= 0) {
      this.revoke(owner, token, lease);
      return;
    }
    lease.expiryTimer = setTimeout(() => this.scheduleExpiry(owner, token, lease), remaining);
    lease.expiryTimer.unref();
  }
}
