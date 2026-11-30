import type { AgentProvider, ProviderSnapshotEntry } from "./agent-sdk-types.js";

const PROVIDER_CATALOG_TTL_MS = 5 * 60_000;

type RetryDeadlines = Map<string, Map<AgentProvider, number>>;

export function firstReadyCatalog(
  ...entries: (ProviderSnapshotEntry | undefined)[]
): ProviderSnapshotEntry | undefined {
  return entries.find((entry) => entry?.status === "ready");
}

export class ProviderCatalogFreshness {
  private deadlines: RetryDeadlines = new Map();

  needsRefresh(cwd: string, provider: AgentProvider, entry?: ProviderSnapshotEntry): boolean {
    if (!entry || entry.status === "loading") return true;
    if (!entry.enabled) return false;
    const now = Date.now();
    const retryAfter = this.deadlines.get(cwd)?.get(provider);
    if (retryAfter !== undefined) return now >= retryAfter;
    if (entry.status !== "ready") return false;
    const fetchedAt = Date.parse(entry.fetchedAt ?? "");
    return !Number.isFinite(fetchedAt) || now - fetchedAt >= PROVIDER_CATALOG_TTL_MS;
  }

  recordResult(cwd: string, provider: AgentProvider, retry: boolean): void {
    if (!retry) {
      this.clearScope(cwd, [provider]);
      return;
    }
    const retries = this.deadlines.get(cwd) ?? new Map<AgentProvider, number>();
    retries.set(provider, Date.now() + PROVIDER_CATALOG_TTL_MS);
    this.deadlines.set(cwd, retries);
  }

  clearScope(cwd: string, providers?: readonly AgentProvider[]): void {
    const retries = this.deadlines.get(cwd);
    if (!retries || !providers) {
      this.deadlines.delete(cwd);
      return;
    }
    for (const provider of providers) retries.delete(provider);
    if (retries.size === 0) this.deadlines.delete(cwd);
  }

  clear(providers?: readonly AgentProvider[]): void {
    if (!providers) {
      this.deadlines.clear();
      return;
    }
    for (const cwd of this.deadlines.keys()) this.clearScope(cwd, providers);
  }

  capture(): RetryDeadlines {
    // Staging drops whole scopes; it does not mutate the captured deadline maps.
    return new Map(this.deadlines);
  }

  restore(deadlines: RetryDeadlines): void {
    this.deadlines = new Map(deadlines);
  }
}
