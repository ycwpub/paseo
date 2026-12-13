// Native state only. Parent maps to its authoritative Paseo transport, never a second hub.
export interface SessionKey {
  ownerID: string;
  serverID: string;
  sessionID: string;
}
export interface SessionMessage {
  id: string;
  role: string;
  text: string;
}
export interface SessionProjection {
  key: SessionKey;
  revision: number;
  title: string;
  messages: SessionMessage[];
  summary: string;
  updatedAt: number;
}
export type ActionKind = "message" | "seen" | "todo";
export interface SessionAction {
  id: string;
  key: SessionKey;
  revision: number;
  kind: ActionKind;
  text: string;
  expiresAt: number;
}
export interface SessionAck {
  action: SessionAction;
  revision: number;
}
export type ActionState = "pending" | "dispatched" | "unknown" | "acknowledged" | "expired";
export interface ActionEntry {
  action: SessionAction;
  state: ActionState;
}
export interface NativeParentSession {
  readonly ownerID: string;
  readonly enrolledServerID?: string;
  readonly connected: boolean;
  authorized(operation: string): boolean;
  sessions(): Promise<SessionProjection[]>;
  projection(key: SessionKey): Promise<SessionProjection>;
  perform(action: SessionAction): Promise<SessionAck>;
}
export interface JournalStore {
  read(): Promise<string | undefined>;
  write(value: string): Promise<void>;
}
interface Journal {
  version: number;
  ownerID: string;
  selected?: SessionKey;
  entries: ActionEntry[];
  projections: SessionProjection[];
}
export class NativeFailure extends Error {
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}
function sameKey(a: SessionKey, b: SessionKey): boolean {
  return a.ownerID === b.ownerID && a.serverID === b.serverID && a.sessionID === b.sessionID;
}
function validKey(key: SessionKey): boolean {
  return (
    !!key &&
    [key.ownerID, key.serverID, key.sessionID].every(
      (v) => typeof v === "string" && v.length > 0 && v.length <= 256,
    )
  );
}
function sameAction(a: SessionAction, b: SessionAction): boolean {
  return (
    !!b &&
    sameKey(a.key, b.key) &&
    a.id === b.id &&
    a.revision === b.revision &&
    a.kind === b.kind &&
    a.text === b.text &&
    a.expiresAt === b.expiresAt
  );
}
function validAction(action: SessionAction): boolean {
  return (
    !!action &&
    validKey(action.key) &&
    typeof action.id === "string" &&
    action.id.length > 0 &&
    action.id.length <= 256 &&
    Number.isSafeInteger(action.revision) &&
    action.revision > 0 &&
    ["message", "seen", "todo"].includes(action.kind) &&
    typeof action.text === "string" &&
    action.text.length <= 100000 &&
    (action.kind === "seen" || action.text.trim().length > 0) &&
    Number.isFinite(action.expiresAt)
  );
}
function validProjection(row: SessionProjection): boolean {
  return (
    !!row &&
    validKey(row.key) &&
    Number.isSafeInteger(row.revision) &&
    row.revision > 0 &&
    typeof row.title === "string" &&
    typeof row.summary === "string" &&
    Number.isFinite(row.updatedAt) &&
    Array.isArray(row.messages) &&
    row.messages.length <= 2000 &&
    row.messages.every(
      (m) =>
        !!m && typeof m.id === "string" && typeof m.role === "string" && typeof m.text === "string",
    )
  );
}
function copy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}
export class NativeSessionClient {
  private active: boolean = true;
  private static writers: WeakMap<JournalStore, Promise<void>> = new WeakMap();
  private flushing: boolean = false;
  private constructor(
    private parent: NativeParentSession,
    private store: JournalStore,
    private journal: Journal,
  ) {}
  static async open(
    parent: NativeParentSession,
    store: JournalStore,
  ): Promise<NativeSessionClient> {
    return NativeSessionClient.exclusive(store, async () => {
      const journal = await NativeSessionClient.read(parent, store);
      for (const entry of journal.entries)
        if (entry.state === "dispatched") entry.state = "unknown";
      await store.write(JSON.stringify(journal));
      return new NativeSessionClient(parent, store, journal);
    });
  }
  private static async exclusive<T>(store: JournalStore, work: () => Promise<T>): Promise<T> {
    const operation = (NativeSessionClient.writers.get(store) ?? Promise.resolve()).then(work);
    NativeSessionClient.writers.set(
      store,
      operation.then(
        () => undefined,
        () => undefined,
      ),
    );
    return operation;
  }
  private static async read(parent: NativeParentSession, store: JournalStore): Promise<Journal> {
    const raw = await store.read();
    const journal: Journal = raw
      ? (JSON.parse(raw) as Journal)
      : { version: 1, ownerID: parent.ownerID, entries: [], projections: [] };
    if (journal.ownerID !== parent.ownerID)
      throw new NativeFailure("permission_denied", "Native journal owner mismatch");
    if (
      journal.version !== 1 ||
      !Array.isArray(journal.entries) ||
      !Array.isArray(journal.projections) ||
      journal.entries.some(
        (e) =>
          !validAction(e.action) ||
          e.action.key.ownerID !== parent.ownerID ||
          !["pending", "dispatched", "unknown", "acknowledged", "expired"].includes(e.state),
      ) ||
      new Set(journal.entries.map((e) => e.action.id)).size !== journal.entries.length ||
      journal.projections.some((p) => !validProjection(p) || p.key.ownerID !== parent.ownerID) ||
      (journal.selected &&
        (!validKey(journal.selected) || journal.selected.ownerID !== parent.ownerID))
    )
      throw new NativeFailure("invalid_request", "Corrupt native journal; refusing to replay");
    if (
      parent.enrolledServerID &&
      ((journal.selected && journal.selected.serverID !== parent.enrolledServerID) ||
        journal.entries.some((e) => e.action.key.serverID !== parent.enrolledServerID) ||
        journal.projections.some((p) => p.key.serverID !== parent.enrolledServerID))
    )
      throw new NativeFailure("permission_denied", "Native journal host mismatch");
    return journal;
  }
  get selectedKey(): SessionKey | undefined {
    return this.active && this.journal.selected ? copy(this.journal.selected) : undefined;
  }
  get connected(): boolean {
    return this.active && this.parent.connected;
  }
  get entries(): ActionEntry[] {
    return copy(this.journal.entries);
  }
  revoke(): void {
    this.active = false;
  }
  require(key: SessionKey, operation: string): void {
    if (
      !this.active ||
      !validKey(key) ||
      key.ownerID !== this.parent.ownerID ||
      (this.parent.enrolledServerID !== undefined &&
        key.serverID !== this.parent.enrolledServerID) ||
      !this.parent.authorized(operation)
    )
      throw new NativeFailure("permission_denied", "Paseo session permission absent or revoked");
  }
  private async change(work: (journal: Journal) => void): Promise<void> {
    await NativeSessionClient.exclusive(this.store, async () => {
      const next = await NativeSessionClient.read(this.parent, this.store);
      work(next);
      await this.store.write(JSON.stringify(next));
      this.journal = next;
    });
  }
  async restore(key: SessionKey): Promise<void> {
    await this.change((j) => {
      this.require(key, "session.read");
      j.selected = copy(key);
    });
  }
  async list(): Promise<SessionProjection[]> {
    if (!this.active || !this.parent.authorized("session.read"))
      throw new NativeFailure("permission_denied", "Session list denied");
    const rows = this.parent.connected
      ? await this.parent.sessions()
      : copy(this.journal.projections);
    for (const row of rows) {
      this.require(row.key, "session.read");
      if (!validProjection(row))
        throw new NativeFailure("invalid_request", "Invalid session projection");
    }
    return rows;
  }
  async load(key: SessionKey): Promise<SessionProjection> {
    this.require(key, "session.read");
    const row = this.parent.connected
      ? await this.parent.projection(key)
      : this.journal.projections.find((p) => sameKey(p.key, key));
    this.require(key, "session.read");
    if (!row) throw new NativeFailure("unavailable", "No offline projection for selected session");
    if (!validProjection(row) || !sameKey(row.key, key))
      throw new NativeFailure("conflict", "Session projection correlation mismatch");
    await this.change((j) => {
      this.require(key, "session.read");
      j.selected = copy(key);
      const old = j.projections.find((p) => sameKey(p.key, key));
      if (old && old.revision > row.revision)
        throw new NativeFailure("conflict", "Session projection revision regressed");
      j.projections = j.projections.filter((p) => !sameKey(p.key, key)).slice(-49);
      j.projections.push(copy(row));
    });
    return copy(row);
  }
  async enqueue(action: SessionAction): Promise<void> {
    const frozen = copy(action);
    await this.change((j) => {
      this.require(frozen.key, "session." + frozen.kind);
      if (!validAction(frozen))
        throw new NativeFailure("invalid_request", "Invalid session action");
      if (j.entries.some((e) => e.action.id === frozen.id))
        throw new NativeFailure("conflict", "Action ID reserved including tombstones");
      if (j.entries.filter((e) => e.state === "pending").length >= 200)
        throw new NativeFailure("unavailable", "Session outbox full");
      j.entries.push({ action: frozen, state: "pending" });
    });
  }
  async acknowledge(ack: SessionAck): Promise<void> {
    await this.change((j) => {
      if (!validAction(ack.action)) throw new NativeFailure("conflict", "Invalid ACK");
      this.require(ack.action.key, "session." + ack.action.kind);
      const entry = j.entries.find((e) => e.action.id === ack.action.id);
      if (
        !entry ||
        !sameAction(entry.action, ack.action) ||
        ack.revision !== ack.action.revision ||
        !["dispatched", "unknown", "acknowledged"].includes(entry.state)
      )
        throw new NativeFailure("conflict", "ACK tuple, revision, payload or state mismatch");
      entry.state = "acknowledged";
    });
  }
  async flush(): Promise<void> {
    if (this.flushing) return;
    this.flushing = true;
    try {
      await this.change((j) => {
        for (const e of j.entries)
          if (e.state === "pending" && e.action.expiresAt <= Date.now()) e.state = "expired";
      });
      for (const row of this.entries) {
        if (row.state !== "pending") continue;
        this.require(row.action.key, "session." + row.action.kind);
        if (!this.parent.connected) return;
        await this.change((j) => {
          this.require(row.action.key, "session." + row.action.kind);
          const current = j.entries.find((e) => e.action.id === row.action.id);
          if (!current || current.state !== "pending")
            throw new NativeFailure("conflict", "Dispatch state changed");
          current.state = "dispatched";
        });
        try {
          const ack = await this.parent.perform(copy(row.action));
          if (!sameAction(row.action, ack.action))
            throw new NativeFailure("conflict", "ACK belongs to a different dispatched action");
          await this.acknowledge(ack);
        } catch (error) {
          await this.change((j) => {
            const current = j.entries.find((entry) => entry.action.id === row.action.id);
            if (current && current.state === "dispatched") current.state = "unknown";
          });
          throw error;
        }
      }
    } finally {
      this.flushing = false;
    }
  }
}
