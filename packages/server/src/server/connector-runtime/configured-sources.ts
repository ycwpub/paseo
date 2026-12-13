import {
  ConfiguredSourceSchema,
  ConnectorIdentitySchema,
  type ConnectorCall,
  type ConfiguredSource,
} from "@getpaseo/protocol/connector-runtime";
import { InboxContextSchema, type InboxContext } from "@getpaseo/protocol/personal-inbox";
import type { DaemonDatabase } from "../database/index.js";
import {
  ConnectorService,
  type ConnectorAdapter,
  type ConnectorIdentity,
  type ConnectorServiceOptions,
} from "./connector-service.js";

export interface ManagedConnector extends ConnectorAdapter {
  watch?(onChange: () => Promise<void>, signal: AbortSignal): Promise<void>;
  close?(): void;
}
export type ConnectorFactories = Partial<
  Record<ConfiguredSource["kind"], (source: ConfiguredSource) => Promise<ManagedConnector>>
>;
interface Options extends ConnectorServiceOptions {
  db: DaemonDatabase;
  factories: ConnectorFactories;
  onWatchError?: (source: ConfiguredSource, error: unknown) => void;
}
const key = (value: ConnectorIdentity) =>
  JSON.stringify([value.ownerId, value.scopeId, value.connectorId]);

/** Only credential references are persisted; parent resolvers own credentials and permissions. */
export class ConfiguredConnectorRegistry {
  private readonly runtime: ConnectorService;
  private readonly active = new Map<
    string,
    { adapter: ManagedConnector; controller: AbortController; revision: number }
  >();
  private readonly activating = new Map<string, Promise<void>>();
  private stopped = false;
  constructor(private readonly options: Options) {
    this.runtime = new ConnectorService({
      inbox: options.inbox,
      approveAction: options.approveAction,
      authorize: (identity) => {
        const source = this.get(identity),
          active = this.active.get(key(identity));
        return (
          !this.stopped &&
          options.authorize(identity) &&
          Boolean(source?.enabled && active?.revision === source.revision)
        );
      },
    });
  }
  private get(identity: ConnectorIdentity): ConfiguredSource | null {
    const row = this.options.db.read((sql) =>
      sql.get<{ data: string }>(
        "SELECT data FROM connector_runtime_sources WHERE owner=? AND scope=? AND id=?",
        identity.ownerId,
        identity.scopeId,
        identity.connectorId,
      ),
    );
    return row ? ConfiguredSourceSchema.parse(JSON.parse(row.data)) : null;
  }
  list(input: InboxContext): ConfiguredSource[] {
    const context = InboxContextSchema.parse(input);
    return this.options.db.read((sql) =>
      sql
        .all<{ data: string }>(
          "SELECT data FROM connector_runtime_sources WHERE owner=? AND scope=? ORDER BY id LIMIT 200",
          context.ownerId,
          context.scopeId,
        )
        .map((row) => ConfiguredSourceSchema.parse(JSON.parse(row.data)))
        .filter((source) => this.options.authorize(source)),
    );
  }
  async configure(input: ConfiguredSource): Promise<ConfiguredSource> {
    if (this.stopped) throw new Error("Connector registry stopped");
    const source = ConfiguredSourceSchema.parse(input);
    if (!this.options.authorize(source)) throw new Error("Source access was revoked");
    // settings are non-secret, factory-validated configuration. Credentials never belong here.
    const containsCredentials = (value: unknown): boolean =>
      Boolean(
        value &&
        typeof value === "object" &&
        Object.entries(value).some(
          ([name, child]) =>
            /(password|token|secret|authorization)/i.test(name) || containsCredentials(child),
        ),
      );
    if (containsCredentials(source.settings))
      throw new Error("Use credentialRef for source credentials");
    const saved = this.options.db.write((sql) => {
      const previous = this.get(source);
      if (source.revision !== undefined && source.revision !== previous?.revision)
        throw new Error("Source configuration revision changed");
      const next = { ...source, revision: (previous?.revision ?? 0) + 1 };
      sql.run(
        "INSERT INTO connector_runtime_sources VALUES (?,?,?,?,?,?) ON CONFLICT(owner,scope,id) DO UPDATE SET kind=excluded.kind,account=excluded.account,data=excluded.data",
        source.ownerId,
        source.scopeId,
        source.connectorId,
        source.kind,
        source.account,
        JSON.stringify(next),
      );
      return next;
    });
    this.deactivate(saved);
    if (saved.enabled) await this.activate(saved);
    return saved;
  }
  revoke(input: ConnectorIdentity): void {
    const identity = ConnectorIdentitySchema.parse(input);
    if (!this.options.authorize(identity)) throw new Error("Source access was revoked");
    this.options.db.write((sql) => {
      const source = this.get(identity);
      if (!source) throw new Error("Connector not found");
      sql.run(
        "UPDATE connector_runtime_sources SET data=? WHERE owner=? AND scope=? AND id=?",
        JSON.stringify({ ...source, enabled: false, revision: source.revision! + 1 }),
        identity.ownerId,
        identity.scopeId,
        identity.connectorId,
      );
    });
    this.deactivate(identity);
  }
  private deactivate(identity: ConnectorIdentity): void {
    const active = this.active.get(key(identity));
    this.active.delete(key(identity));
    this.runtime.unregister(identity);
    active?.controller.abort(new Error("Source access was revoked"));
    active?.adapter.close?.();
  }
  private async activate(source: ConfiguredSource): Promise<void> {
    const id = key(source),
      pending = this.activating.get(id);
    if (this.stopped) throw new Error("Connector registry stopped");
    if (pending) {
      await pending.catch(() => {});
      return this.activate(source);
    }
    if (this.active.get(id)?.revision === source.revision) return;
    const factory = this.options.factories[source.kind];
    if (!factory) throw new Error(`No ${source.kind} source adapter installed`);
    const task = (async () => {
      const adapter = await factory(source);
      const current = this.get(source);
      if (
        this.stopped ||
        !current?.enabled ||
        current.revision !== source.revision ||
        !this.options.authorize(source)
      ) {
        adapter.close?.();
        throw new Error("Source access was revoked or registry stopped");
      }
      if (
        adapter.id !== source.connectorId ||
        adapter.kind !== source.kind ||
        adapter.account !== source.account
      ) {
        adapter.close?.();
        throw new Error("Source adapter identity mismatch");
      }
      const controller = new AbortController();
      this.active.set(id, { adapter, controller, revision: source.revision! });
      this.runtime.register({ ...source, adapter });
    })();
    this.activating.set(id, task);
    try {
      await task;
    } finally {
      if (this.activating.get(id) === task) this.activating.delete(id);
    }
  }
  async restore(): Promise<void> {
    const rows = this.options.db.read((sql) =>
      sql.all<{ data: string }>(
        "SELECT data FROM connector_runtime_sources WHERE json_extract(data,'$.enabled')=1 LIMIT 200",
      ),
    );
    for (const row of rows) {
      const source = ConfiguredSourceSchema.parse(JSON.parse(row.data));
      if (this.options.authorize(source)) await this.activate(source);
    }
  }
  async sync(input: ConnectorIdentity & { maxPages?: number; signal?: AbortSignal }) {
    const identity = ConnectorIdentitySchema.parse(input),
      source = this.get(identity);
    if (!source?.enabled) throw new Error("Connector disabled or revoked");
    if (!this.options.authorize(identity)) throw new Error("Source access was revoked");
    await this.activate(source);
    const active = this.active.get(key(identity))!;
    return this.runtime.sync({
      ...input,
      signal: input.signal
        ? AbortSignal.any([input.signal, active.controller.signal])
        : active.controller.signal,
    });
  }
  private async ready(input: ConnectorIdentity) {
    const source = this.get(input);
    if (!source?.enabled) throw new Error("Connector disabled or revoked");
    if (!this.options.authorize(input)) throw new Error("Source access was revoked");
    await this.activate(source);
    return this.active.get(key(input))!;
  }
  async capabilities(input: ConnectorIdentity) {
    await this.ready(input);
    return this.runtime.capabilities(input);
  }
  async call(input: ConnectorCall & { signal?: AbortSignal }) {
    const active = await this.ready(input);
    return this.runtime.call({
      ...input,
      signal: input.signal
        ? AbortSignal.any([input.signal, active.controller.signal])
        : active.controller.signal,
    });
  }
  async watch(input: ConnectorIdentity): Promise<void> {
    const source = this.get(input);
    if (!source?.enabled) throw new Error("Connector disabled or revoked");
    await this.sync(input);
    const active = this.active.get(key(input));
    if (!active?.adapter.watch) throw new Error("Source does not support push watching");
    try {
      await active.adapter.watch(async () => {
        await this.sync(input);
      }, active.controller.signal);
    } catch (error) {
      if (!active.controller.signal.aborted) {
        this.options.onWatchError?.(source, error);
        throw error;
      }
    }
  }
  stop(): void {
    this.stopped = true;
    for (const source of this.active.keys()) {
      const [ownerId, scopeId, connectorId] = JSON.parse(source) as string[];
      this.deactivate({ ownerId: ownerId!, scopeId: scopeId!, connectorId: connectorId! });
    }
  }
}
