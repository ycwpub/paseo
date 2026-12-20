import type { Logger } from "pino";
import type { ProviderOverride } from "@getpaseo/protocol/provider-config";
import type {
  ModelSourceCache,
  ModelSourceConfig,
  ModelSourceStatus,
  ModelSourceSyncReport,
} from "@getpaseo/protocol/model-sources";
import { parseModelSourcePayload, type SourceModel } from "./parser.js";
import { readModelSourceCache, writeModelSourceCache } from "./store.js";
import { fetchModelSourcePayload, type FetchModelSourceOptions } from "./fetcher.js";

export const MODEL_SOURCE_DEFAULT_INTERVAL_MINUTES = 1440;
export const MODEL_SOURCE_MIN_INTERVAL_MINUTES = 5;
export const MODEL_SOURCE_STARTUP_DELAY_MS = 3000;

export interface ModelSourceTimers {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface ModelSourceAgentBinding {
  agentId: string;
  provider: string;
  model: string;
  archived: boolean;
}

export interface ModelSourceServiceOptions {
  logger: Logger;
  paseoHome?: string;
  fetchPayload?: (source: ModelSourceConfig) => Promise<unknown>;
  fetchOptions?: FetchModelSourceOptions;
  timers?: ModelSourceTimers;
  startupDelayMs?: number;
  now?: () => number;
  listAgentBindings?: () => Promise<ModelSourceAgentBinding[]>;
}

export interface ModelSourceChangeInfo {
  providers: ReadonlySet<string>;
  aliasesChanged: boolean;
}

interface SourceEntry {
  provider: string;
  source: ModelSourceConfig;
  cache: ModelSourceCache | null;
  cacheLoaded: boolean;
  lastError?: string;
  nextSyncAt?: string;
  timer?: unknown;
  syncing?: Promise<ModelSourceSyncReport>;
}

const systemTimers: ModelSourceTimers = {
  setTimeout(callback, delayMs) {
    const handle = setTimeout(callback, delayMs);
    handle.unref?.();
    return handle;
  },
  clearTimeout(handle) {
    clearTimeout(handle as ReturnType<typeof setTimeout>);
  },
};

function entryKey(provider: string, sourceId: string): string {
  return `${provider}\u0000${sourceId}`;
}

export function resolveSourceIntervalMinutes(source: ModelSourceConfig): number {
  return Math.max(
    MODEL_SOURCE_MIN_INTERVAL_MINUTES,
    source.refreshIntervalMinutes ?? MODEL_SOURCE_DEFAULT_INTERVAL_MINUTES,
  );
}

function modelChangedFields(before: SourceModel, after: SourceModel): string[] {
  const changes: string[] = [];
  if (before.label !== after.label) changes.push("label");
  if ((before.description ?? undefined) !== (after.description ?? undefined)) {
    changes.push("description");
  }
  if (before.contextWindowMaxTokens !== after.contextWindowMaxTokens) {
    changes.push("contextWindow");
  }
  if (before.priority !== after.priority) changes.push("priority");
  if (
    JSON.stringify(before.thinkingOptions ?? null) !== JSON.stringify(after.thinkingOptions ?? null)
  ) {
    changes.push("efforts");
  }
  if ((before.hidden === true) !== (after.hidden === true)) changes.push("hidden");
  return changes;
}

export class ModelSourceService {
  private readonly logger: Logger;
  private readonly paseoHome?: string;
  private readonly fetchPayload: (source: ModelSourceConfig) => Promise<unknown>;
  private readonly timers: ModelSourceTimers;
  private readonly startupDelayMs: number;
  private readonly now: () => number;
  private listAgentBindings?: () => Promise<ModelSourceAgentBinding[]>;

  private entries = new Map<string, SourceEntry>();
  private providerAliases = new Map<string, Record<string, string>>();
  private started = false;
  private disposed = false;
  private readonly listeners = new Set<(info: ModelSourceChangeInfo) => void>();

  constructor(options: ModelSourceServiceOptions) {
    this.logger = options.logger;
    this.paseoHome = options.paseoHome;
    this.fetchPayload =
      options.fetchPayload ?? ((source) => fetchModelSourcePayload(source, options.fetchOptions));
    this.timers = options.timers ?? systemTimers;
    this.startupDelayMs = options.startupDelayMs ?? MODEL_SOURCE_STARTUP_DELAY_MS;
    this.now = options.now ?? Date.now;
    this.listAgentBindings = options.listAgentBindings;
  }

  setAgentBindingsProvider(provider: (() => Promise<ModelSourceAgentBinding[]>) | undefined): void {
    this.listAgentBindings = provider;
  }

  onChange(listener: (info: ModelSourceChangeInfo) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange(info: ModelSourceChangeInfo): void {
    if (info.providers.size === 0 && !info.aliasesChanged) return;
    for (const listener of this.listeners) {
      try {
        listener(info);
      } catch (error) {
        this.logger.warn({ err: error }, "Model source change listener failed");
      }
    }
  }

  // eslint-disable-next-line complexity
  configure(overrides: Record<string, ProviderOverride> | undefined): void {
    if (this.disposed) return;
    const nextEntries = new Map<string, SourceEntry>();
    const nextAliases = new Map<string, Record<string, string>>();
    const changedProviders = new Set<string>();
    let aliasesChanged = false;
    let addedOrConfigured = false;

    for (const [provider, override] of Object.entries(overrides ?? {})) {
      if (override.modelAliases && Object.keys(override.modelAliases).length > 0) {
        nextAliases.set(provider, { ...override.modelAliases });
        if (
          JSON.stringify(override.modelAliases) !==
          JSON.stringify(this.providerAliases.get(provider) ?? {})
        ) {
          changedProviders.add(provider);
          aliasesChanged = true;
        }
      } else if (this.providerAliases.has(provider)) {
        changedProviders.add(provider);
        aliasesChanged = true;
      }

      for (const source of override.modelSources ?? []) {
        if (source.enabled === false) {
          continue;
        }
        const key = entryKey(provider, source.id);
        const existing = this.entries.get(key);
        const sameConfig =
          existing &&
          existing.source.url === source.url &&
          existing.source.format === source.format &&
          JSON.stringify(existing.source.headers ?? {}) === JSON.stringify(source.headers ?? {}) &&
          JSON.stringify(existing.source.mapping ?? {}) === JSON.stringify(source.mapping ?? {}) &&
          existing.source.labelPrefix === source.labelPrefix;
        const entry: SourceEntry = existing
          ? {
              ...existing,
              source,
              cache: sameConfig ? existing.cache : existing.cache,
            }
          : {
              provider,
              source,
              cache: null,
              cacheLoaded: false,
            };
        if (existing && !sameConfig) {
          changedProviders.add(provider);
        }
        if (!existing) addedOrConfigured = true;
        nextEntries.set(key, entry);
      }
    }

    // Clear timers for removed or disabled entries.
    for (const [key, entry] of this.entries) {
      if (!nextEntries.has(key)) {
        if (entry.timer !== undefined) this.timers.clearTimeout(entry.timer);
        changedProviders.add(entry.provider);
      }
    }
    for (const [key, entry] of nextEntries) {
      const previous = this.entries.get(key);
      if (!previous) {
        changedProviders.add(entry.provider);
        continue;
      }
      if (
        previous.source.url !== entry.source.url ||
        previous.source.format !== entry.source.format
      ) {
        changedProviders.add(entry.provider);
      }
      // Keep running timer only when interval unchanged.
      if (
        previous.timer !== undefined &&
        resolveSourceIntervalMinutes(previous.source) !== resolveSourceIntervalMinutes(entry.source)
      ) {
        this.timers.clearTimeout(previous.timer);
        entry.timer = undefined;
      } else if (previous.timer !== undefined) {
        entry.timer = previous.timer;
      }
      entry.syncing = previous.syncing;
    }

    this.entries = nextEntries;
    this.providerAliases = nextAliases;

    if (this.paseoHome) {
      for (const entry of this.entries.values()) {
        if (entry.cacheLoaded) continue;
        entry.cacheLoaded = true;
        void this.loadCachedEntry(entry);
      }
    } else {
      for (const entry of this.entries.values()) entry.cacheLoaded = true;
    }

    if (this.started) {
      for (const entry of this.entries.values()) {
        if (entry.timer === undefined) this.armTimer(entry);
      }
    }

    if (addedOrConfigured || changedProviders.size > 0 || aliasesChanged) {
      this.emitChange({ providers: changedProviders, aliasesChanged });
    }
  }

  private async loadCachedEntry(entry: SourceEntry): Promise<void> {
    if (!this.paseoHome) return;
    const cache = await readModelSourceCache(this.paseoHome, entry.provider, entry.source.id);
    if (this.disposed) return;
    const key = entryKey(entry.provider, entry.source.id);
    const current = this.entries.get(key);
    if (!current) return;
    // A sync that finished while the disk read was in flight owns the fresher cache.
    if (current.cache) return;
    current.cache = cache;
    if (cache) {
      current.lastError = cache.ok ? undefined : cache.error;
      this.emitChange({ providers: new Set([entry.provider]), aliasesChanged: false });
    }
  }

  start(): void {
    if (this.started || this.disposed) return;
    this.started = true;
    for (const entry of this.entries.values()) {
      this.armTimer(entry, true);
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const entry of this.entries.values()) {
      if (entry.timer !== undefined) {
        this.timers.clearTimeout(entry.timer);
        entry.timer = undefined;
      }
    }
    this.listeners.clear();
  }

  private armTimer(entry: SourceEntry, startup = false): void {
    if (this.disposed) return;
    if (entry.timer !== undefined) this.timers.clearTimeout(entry.timer);
    const intervalMs = resolveSourceIntervalMinutes(entry.source) * 60_000;
    const delay = startup ? Math.min(this.startupDelayMs, intervalMs) : intervalMs;
    entry.nextSyncAt = new Date(this.now() + delay).toISOString();
    entry.timer = this.timers.setTimeout(() => {
      entry.timer = undefined;
      void this.syncEntry(entry).finally(() => {
        if (this.disposed) return;
        if (this.entries.get(entryKey(entry.provider, entry.source.id)) !== entry) return;
        this.armTimer(entry);
      });
    }, delay);
  }

  private async syncEntry(entry: SourceEntry): Promise<ModelSourceSyncReport> {
    if (entry.syncing) return entry.syncing;
    const run = this.performSync(entry);
    entry.syncing = run;
    try {
      return await run;
    } finally {
      entry.syncing = undefined;
    }
  }

  // eslint-disable-next-line complexity
  private async performSync(entry: SourceEntry): Promise<ModelSourceSyncReport> {
    const provider = entry.provider;
    const source = entry.source;
    const previousModels = entry.cache?.models ?? [];
    let nextCache: ModelSourceCache;
    let ok = true;
    let errorMessage: string | null = null;
    try {
      const payload = await this.fetchPayload(source);
      const parsed = parseModelSourcePayload(source.format, payload, source);
      nextCache = {
        sourceId: source.id,
        providerId: provider,
        url: source.url,
        format: source.format,
        fetchedAt: new Date(this.now()).toISOString(),
        ok: true,
        models: parsed as unknown as ModelSourceCache["models"],
      };
    } catch (error) {
      ok = false;
      errorMessage = error instanceof Error ? error.message : String(error);
      nextCache = {
        sourceId: source.id,
        providerId: provider,
        url: source.url,
        format: source.format,
        fetchedAt: entry.cache?.fetchedAt ?? null,
        ok: false,
        error: errorMessage,
        models: previousModels,
      };
    }

    const key = entryKey(provider, source.id);
    const current = this.entries.get(key);
    if (current) {
      current.cache = nextCache;
      current.cacheLoaded = true;
      current.lastError = ok ? undefined : (errorMessage ?? undefined);
    }
    if (this.paseoHome) {
      try {
        await writeModelSourceCache(this.paseoHome, nextCache);
      } catch (error) {
        this.logger.warn(
          { err: error, provider, sourceId: source.id },
          "Failed to persist model source cache",
        );
      }
    }

    const previousById = new Map(previousModels.map((model) => [model.id, model]));
    const nextById = new Map(nextCache.models.map((model) => [model.id, model]));
    const added = [...nextById.keys()].filter((id) => !previousById.has(id));
    const removed = [...previousById.keys()].filter((id) => !nextById.has(id));
    const updated = [...nextById.entries()].flatMap(([id, model]) => {
      const before = previousById.get(id);
      if (!before) return [];
      const changes = modelChangedFields(before, model);
      return changes.length > 0 ? [{ id, changes }] : [];
    });

    const bindings = (await this.listAgentBindings?.().catch(() => [])) ?? [];
    const affectedModels = new Set([
      ...removed,
      ...Object.keys(this.providerAliases.get(provider) ?? {}),
    ]);
    const affectedAgents = bindings
      .filter((binding) => binding.provider === provider && affectedModels.has(binding.model))
      .reduce(
        (counts, binding) => {
          if (binding.archived) counts.archived += 1;
          else counts.active += 1;
          return counts;
        },
        { active: 0, archived: 0 },
      );

    const knownIds = new Set<string>(nextById.keys());
    for (const configured of this.entries.values()) {
      if (configured.provider !== provider) continue;
      for (const model of configured.cache?.models ?? []) knownIds.add(model.id);
    }
    const aliasSuggestions: ModelSourceSyncReport["aliasSuggestions"] = [];
    for (const [from, to] of Object.entries(this.providerAliases.get(provider) ?? {})) {
      if (!knownIds.has(to)) {
        aliasSuggestions.push({
          from,
          to,
          reason: "别名目标不在当前模型目录，运行时不会生效",
        });
      } else if (removed.includes(from)) {
        aliasSuggestions.push({ from, to, reason: "旧模型已下架，别名仍在生效" });
      }
    }

    this.logger.info(
      {
        provider,
        sourceId: source.id,
        added: added.length,
        removed: removed.length,
        ok,
        error: errorMessage ?? undefined,
      },
      "Model source synced",
    );

    if (current) this.emitChange({ providers: new Set([provider]), aliasesChanged: false });

    return {
      provider,
      sourceId: source.id,
      ok,
      error: errorMessage,
      added,
      removed,
      updated,
      affectedAgents,
      aliasSuggestions,
    };
  }

  async sync(
    filter: { provider?: string; sourceId?: string } = {},
  ): Promise<ModelSourceSyncReport[]> {
    const targets = [...this.entries.values()].filter(
      (entry) =>
        (!filter.provider || entry.provider === filter.provider) &&
        (!filter.sourceId || entry.source.id === filter.sourceId),
    );
    const reports = await Promise.all(targets.map((entry) => this.syncEntry(entry)));
    return reports;
  }

  getModelsByProvider(): Record<string, SourceModel[]> {
    const grouped: Record<string, SourceModel[]> = {};
    for (const entry of this.entries.values()) {
      if (!entry.cache) continue;
      const models = entry.cache.models as SourceModel[];
      const existing = grouped[entry.provider] ?? [];
      const byId = new Map(existing.map((model) => [model.id, model]));
      for (const model of models) byId.set(model.id, model);
      grouped[entry.provider] = [...byId.values()];
    }
    return grouped;
  }

  getAliasesByProvider(): Record<string, Record<string, string>> {
    return Object.fromEntries(this.providerAliases);
  }

  isTargetKnown(provider: string, modelId: string, configuredIds?: ReadonlySet<string>): boolean {
    if (configuredIds?.has(modelId)) return true;
    for (const entry of this.entries.values()) {
      if (entry.provider !== provider) continue;
      if (entry.cache?.models.some((model) => model.id === modelId)) return true;
    }
    return false;
  }

  getStatus(): ModelSourceStatus[] {
    const now = this.now();
    return Array.from(this.entries.values(), (entry) => {
      const intervalMinutes = resolveSourceIntervalMinutes(entry.source);
      const fetchedAtMs = entry.cache?.fetchedAt ? Date.parse(entry.cache.fetchedAt) : NaN;
      const stale =
        !entry.cache?.fetchedAt ||
        !Number.isFinite(fetchedAtMs) ||
        entry.cache?.ok !== true ||
        now - fetchedAtMs > intervalMinutes * 60_000;
      return {
        provider: entry.provider,
        sourceId: entry.source.id,
        url: entry.source.url,
        format: entry.source.format,
        enabled: true,
        refreshIntervalMinutes: intervalMinutes,
        fetchedAt: entry.cache?.fetchedAt ?? null,
        ok: entry.cache?.ok ?? false,
        error: entry.lastError ?? entry.cache?.error ?? null,
        modelCount: entry.cache?.models.length ?? 0,
        stale,
        ...(entry.nextSyncAt ? { nextSyncAt: entry.nextSyncAt } : {}),
      };
    });
  }
}
