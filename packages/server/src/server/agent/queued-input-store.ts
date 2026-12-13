import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

const WORKER_LEASE_MS = 60_000;

export interface QueuedInputResources {
  selectedMcpServerIds: string[];
  selectedSkillIds: string[];
}

export interface QueuedInputOrigin {
  runtimeGeneration: string;
  turnId: string;
}

export interface QueuedInputActor {
  clientId: string;
  sessionId: string;
  attribution?: { botId?: string };
}

export interface QueuedInput {
  inputId: string;
  agentId: string;
  prompt: string | unknown[];
  resources?: QueuedInputResources;
  options?: Record<string, unknown>;
  origin?: QueuedInputOrigin;
  actor?: QueuedInputActor;
}

export type QueuedInputStatus = "queued" | "delivering" | "delivered" | "unknown" | "deleted";

export interface QueuedInputAttempt {
  runtimeGeneration: string;
  owner: string;
}

export interface QueuedInputRecord {
  inputId: string;
  agentId: string;
  prompt: string | unknown[];
  resources: QueuedInputResources;
  options: Record<string, unknown>;
  origin: QueuedInputOrigin;
  actor: QueuedInputActor;
  revision: number;
  status: QueuedInputStatus;
  enqueuedAt: number;
  order: number;
  nativeTurnId?: string;
  attempt?: QueuedInputAttempt;
  removedAt?: number;
  settledAt?: number;
}

type StoredRecord = QueuedInputRecord;

interface StateShape {
  version: 1;
  records: StoredRecord[];
  nextOrder: number;
}

export interface QueuedInputProjection {
  inputId: string;
  agentId: string;
  revision: number;
  status: QueuedInputStatus | "expired";
  prompt: string | unknown[];
  resources: QueuedInputResources;
  nativeTurnId?: string;
}

export interface QueuedInputStoreOptions {
  now?: () => number;
  maxCount?: number;
  maxBytes?: number;
  ttlMs?: number;
  retentionMs?: number;
}

function assertSerializable(value: unknown, path: string): void {
  if (value === null) return;
  const kind = typeof value;
  if (kind === "string" || kind === "boolean") return;
  if (kind === "number") {
    if (!Number.isFinite(value)) throw new Error(`Input ${path} is not serializable`);
    return;
  }
  if (kind === "undefined" || kind === "function" || kind === "symbol" || kind === "bigint") {
    throw new Error(`Input ${path} is not serializable`);
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertSerializable(entry, `${path}[${index}]`));
    return;
  }
  if (kind === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>))
      assertSerializable(entry, `${path}.${key}`);
    return;
  }
  throw new Error(`Input ${path} is not serializable`);
}

function normalizeInput(
  input: QueuedInput,
): Omit<StoredRecord, "revision" | "status" | "enqueuedAt" | "order"> {
  if (typeof input.inputId !== "string" || input.inputId.length === 0 || input.inputId.length > 256)
    throw new Error("inputId");
  if (typeof input.agentId !== "string" || input.agentId.length === 0 || input.agentId.length > 256)
    throw new Error("agentId");
  const normalized = {
    inputId: input.inputId,
    agentId: input.agentId,
    prompt: input.prompt,
    resources: input.resources ?? { selectedMcpServerIds: [], selectedSkillIds: [] },
    options: input.options ?? {},
    origin: input.origin ?? { runtimeGeneration: "", turnId: "" },
    actor: input.actor ?? { clientId: "", sessionId: "" },
  };
  assertSerializable(normalized, "queued input");
  return normalized;
}

function digestOf(
  record: Omit<
    StoredRecord,
    | "revision"
    | "status"
    | "enqueuedAt"
    | "order"
    | "nativeTurnId"
    | "attempt"
    | "removedAt"
    | "settledAt"
  >,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        inputId: record.inputId,
        agentId: record.agentId,
        prompt: record.prompt,
        resources: record.resources,
        options: record.options,
        origin: record.origin,
        actor: record.actor,
      }),
    )
    .digest("hex");
}

/** Private daemon-owned ordered queue of inputs pending native delivery. */
export class QueuedInputStore {
  private readonly now: () => number;
  private readonly maxCount: number;
  private readonly maxBytes: number;
  private readonly ttlMs: number;
  private readonly retentionMs: number;
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly dir: string,
    options: QueuedInputStoreOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.maxCount = options.maxCount ?? Number.POSITIVE_INFINITY;
    this.maxBytes = options.maxBytes ?? Number.POSITIVE_INFINITY;
    this.ttlMs = options.ttlMs ?? Number.POSITIVE_INFINITY;
    this.retentionMs = options.retentionMs ?? Number.POSITIVE_INFINITY;
    this.tryReopenUnknown();
  }

  private withLock<T>(operation: () => Promise<T> | T): Promise<T> {
    const run = this.tail.then(operation, operation);
    this.tail = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  private statePath(): string {
    return join(this.dir, "state.json");
  }

  private assertPrivateDir(): void {
    if (existsSync(this.dir) && lstatSync(this.dir).isSymbolicLink())
      throw new Error("private store directory must not be a symlink");
    if (existsSync(this.statePath()) && lstatSync(this.statePath()).isSymbolicLink())
      throw new Error("private store file must not be a symlink");
  }

  private ensureDir(): void {
    this.assertPrivateDir();
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    chmodSync(this.dir, 0o700);
  }

  private loadState(): StateShape {
    const path = this.statePath();
    if (!existsSync(path)) return { version: 1, records: [], nextOrder: 1 };
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(path, "utf8"));
    } catch {
      throw new Error("store state is unreadable");
    }
    if (!parsed || typeof parsed !== "object" || !Array.isArray((parsed as StateShape).records))
      throw new Error("store state is invalid");
    return parsed as StateShape;
  }

  private persist(state: StateShape): void {
    this.ensureDir();
    const path = this.statePath();
    const temp = join(this.dir, `.state.json.tmp-${randomUUID()}`);
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify(state));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(temp, 0o600);
    renameSync(temp, path);
  }

  private effectiveStatus(record: StoredRecord): QueuedInputStatus | "expired" {
    if (record.status === "queued" && this.now() > record.enqueuedAt + this.ttlMs) return "expired";
    return record.status;
  }

  private cleanup(records: StoredRecord[]): StoredRecord[] {
    const now = this.now();
    return records.filter((record) => {
      if (record.status === "queued" && now > record.enqueuedAt + this.ttlMs + this.retentionMs)
        return false;
      if (
        record.status === "deleted" &&
        record.removedAt !== undefined &&
        now > record.removedAt + this.retentionMs
      )
        return false;
      if (record.status === "delivered" || record.status === "unknown") {
        const settledAt = record.settledAt ?? record.enqueuedAt;
        if (now > settledAt + this.retentionMs) return false;
      }
      return true;
    });
  }

  private tryReopenUnknown(): void {
    try {
      if (!existsSync(this.statePath())) return;
      const state = this.loadState();
      let changed = false;
      for (const record of state.records) {
        if (record.status === "delivering" && !this.hasLiveWorker(record.agentId)) {
          record.status = "unknown";
          changed = true;
        }
      }
      if (changed) this.persist(state);
    } catch {
      // Reopen is best-effort; authoritative reads still fail closed on invalid data.
    }
  }

  private hasLiveWorker(agentId: string): boolean {
    const path = this.workerPath(agentId);
    if (!existsSync(path)) return false;
    try {
      const lock = JSON.parse(readFileSync(path, "utf8")) as { acquiredAt?: number };
      return typeof lock.acquiredAt === "number" && this.now() - lock.acquiredAt < WORKER_LEASE_MS;
    } catch {
      return false;
    }
  }

  private workerPath(agentId: string): string {
    return join(this.dir, "workers", `${agentId}.json`);
  }

  private readWorkerLock(agentId: string): { owner: string; acquiredAt: number } | null {
    const path = this.workerPath(agentId);
    if (!existsSync(path)) return null;
    try {
      const lock = JSON.parse(readFileSync(path, "utf8")) as {
        owner?: string;
        acquiredAt?: number;
      };
      if (typeof lock.owner !== "string" || typeof lock.acquiredAt !== "number") return null;
      if (this.now() - lock.acquiredAt >= WORKER_LEASE_MS) return null;
      return { owner: lock.owner, acquiredAt: lock.acquiredAt };
    } catch {
      return null;
    }
  }

  private writeWorkerLock(agentId: string, owner: string): void {
    this.ensureDir();
    const dir = dirname(this.workerPath(agentId));
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(dir, 0o700);
    const temp = `${this.workerPath(agentId)}.tmp-${randomUUID()}`;
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeFileSync(fd, JSON.stringify({ owner, pid: process.pid, acquiredAt: this.now() }));
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    chmodSync(temp, 0o600);
    renameSync(temp, this.workerPath(agentId));
  }

  private project(record: StoredRecord): QueuedInputProjection {
    const projection: QueuedInputProjection = {
      inputId: record.inputId,
      agentId: record.agentId,
      revision: record.revision,
      status: this.effectiveStatus(record),
      prompt: record.prompt,
      resources: record.resources,
    };
    if (record.nativeTurnId !== undefined) projection.nativeTurnId = record.nativeTurnId;
    return projection;
  }

  private full(record: StoredRecord): QueuedInputRecord {
    const copy = structuredClone(record) as QueuedInputRecord;
    copy.status = this.effectiveStatus(record) as QueuedInputStatus;
    return copy;
  }

  async enqueue(input: QueuedInput): Promise<QueuedInputProjection> {
    return this.withLock(() => {
      this.assertPrivateDir();
      let state = this.loadState();
      const normalized = normalizeInput(input);
      const digest = digestOf(normalized);
      const existing = state.records.find((record) => record.inputId === input.inputId);
      if (existing) {
        const existingDigest = digestOf(existing);
        if (existingDigest !== digest) throw new Error("conflict");
        return this.project(existing);
      }
      const byteLength = Buffer.byteLength(JSON.stringify(normalized));
      if (byteLength > this.maxBytes) throw new Error("bytes");
      const cleaned = this.cleanup(state.records);
      if (cleaned.length !== state.records.length) {
        state = { ...state, records: cleaned };
      }
      if (state.records.length >= this.maxCount) throw new Error("capacity");
      const record: StoredRecord = {
        ...normalized,
        revision: 1,
        status: "queued",
        enqueuedAt: this.now(),
        order: state.nextOrder,
      };
      state.records.push(record);
      state.nextOrder += 1;
      this.persist(state);
      return this.project(record);
    });
  }

  async get(agentId: string, inputId: string): Promise<QueuedInputProjection | null> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const record = state.records.find((entry) => entry.inputId === inputId);
      if (!record) return null;
      if (record.agentId !== agentId) throw new Error("ownership");
      return this.project(record);
    });
  }

  async list(agentId: string): Promise<QueuedInputProjection[]> {
    return this.withLock(() => {
      this.assertPrivateDir();
      let state = this.loadState();
      const cleaned = this.cleanup(state.records);
      if (cleaned.length !== state.records.length) {
        state = { ...state, records: cleaned };
        this.persist(state);
      }
      return state.records
        .filter((record) => record.agentId === agentId)
        .sort((a, b) => a.order - b.order)
        .map((record) => this.project(record));
    });
  }

  async edit(
    agentId: string,
    inputId: string,
    revision: number,
    changes: { prompt?: string | unknown[]; resources?: QueuedInputResources },
  ): Promise<QueuedInputProjection> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const record = state.records.find((entry) => entry.inputId === inputId);
      if (!record) throw new Error("not found");
      if (record.agentId !== agentId) throw new Error("ownership");
      if (this.effectiveStatus(record) !== "queued") throw new Error("queued");
      if (record.revision !== revision) throw new Error("revision");
      if (changes.prompt !== undefined) record.prompt = changes.prompt;
      if (changes.resources !== undefined) record.resources = changes.resources;
      record.revision += 1;
      this.persist(state);
      return this.project(record);
    });
  }

  async reorder(
    agentId: string,
    entries: Array<{ inputId: string; revision: number }>,
  ): Promise<void> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const queued = state.records.filter(
        (record) => record.agentId === agentId && this.effectiveStatus(record) === "queued",
      );
      const seen = new Set<string>();
      for (const entry of entries) {
        if (seen.has(entry.inputId)) throw new Error("duplicate");
        seen.add(entry.inputId);
        const record = queued.find((candidate) => candidate.inputId === entry.inputId);
        if (!record) throw new Error("revision");
        if (record.revision !== entry.revision) throw new Error("revision");
      }
      const mentioned = new Set(entries.map((entry) => entry.inputId));
      const remaining = queued.filter((record) => !mentioned.has(record.inputId));
      const reordered = [
        ...entries.map((entry) => queued.find((record) => record.inputId === entry.inputId)!),
        ...remaining,
      ];
      const startOrder = queued.reduce(
        (min, record) => Math.min(min, record.order),
        Number.POSITIVE_INFINITY,
      );
      reordered.forEach((record, index) => {
        record.order = startOrder + index;
        record.revision += 1;
      });
      this.persist(state);
    });
  }

  async remove(
    agentId: string,
    inputId: string,
    revision: number,
    reason: string,
  ): Promise<QueuedInputProjection> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const record = state.records.find((entry) => entry.inputId === inputId);
      if (!record) throw new Error("not found");
      if (record.agentId !== agentId) throw new Error("ownership");
      const status = this.effectiveStatus(record);
      if (status !== "queued" && status !== "unknown") throw new Error("queued");
      if (record.revision !== revision) throw new Error("revision");
      void reason;
      record.status = "deleted";
      record.removedAt = this.now();
      record.revision += 1;
      this.persist(state);
      return this.project(record);
    });
  }

  async acquireWorker(agentId: string): Promise<string | null> {
    return this.withLock(() => {
      this.ensureDir();
      const existing = this.readWorkerLock(agentId);
      if (existing) return null;
      const owner = randomUUID();
      this.writeWorkerLock(agentId, owner);
      return owner;
    });
  }

  async releaseWorker(owner: string): Promise<void> {
    return this.withLock(() => {
      this.ensureDir();
      for (const path of this.workerLockPaths())
        try {
          const lock = JSON.parse(readFileSync(path, "utf8")) as { owner?: string };
          if (lock.owner === owner) rmSync(path, { force: true });
        } catch {
          // Ignore unreadable worker locks.
        }
    });
  }

  private workerLockPaths(): string[] {
    const dir = join(this.dir, "workers");
    if (!existsSync(dir)) return [];
    return readdirSync(dir).map((name) => join(dir, name));
  }

  async beginDelivery(
    owner: string,
    inputId: string,
    revision: number,
    runtimeGeneration: string,
  ): Promise<QueuedInputRecord> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const record = state.records.find((entry) => entry.inputId === inputId);
      if (!record) throw new Error("not found");
      const lock = this.readWorkerLock(record.agentId);
      if (!lock || lock.owner !== owner) throw new Error("ownership");
      if (this.effectiveStatus(record) !== "queued") throw new Error("queued");
      if (record.revision !== revision) throw new Error("revision");
      record.status = "delivering";
      record.attempt = { runtimeGeneration, owner };
      record.revision += 1;
      this.persist(state);
      return this.full(record);
    });
  }

  async finishDelivery(
    owner: string,
    inputId: string,
    revision: number,
    status: "delivered" | "unknown" | "queued",
    nativeTurnId?: string,
  ): Promise<QueuedInputRecord> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const record = state.records.find((entry) => entry.inputId === inputId);
      if (!record) throw new Error("not found");
      const lock = this.readWorkerLock(record.agentId);
      if (!lock || lock.owner !== owner) throw new Error("ownership");
      if (record.status !== "delivering") throw new Error("delivering");
      if (record.revision !== revision) throw new Error("revision");
      record.status = status;
      if (status === "delivered" && nativeTurnId !== undefined) record.nativeTurnId = nativeTurnId;
      if (status === "unknown") record.nativeTurnId = undefined;
      if (status === "queued") {
        // Only a proven pre-submission deferral may return an intent to the queue.
        record.attempt = undefined;
        record.settledAt = undefined;
      } else {
        record.settledAt = this.now();
      }
      record.revision += 1;
      this.persist(state);
      return this.full(record);
    });
  }

  async recover(owner: string): Promise<void> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      let changed = false;
      for (const record of state.records) {
        if (record.status !== "delivering") continue;
        const lock = this.readWorkerLock(record.agentId);
        if (lock && lock.owner === owner) {
          record.status = "unknown";
          record.revision += 1;
          changed = true;
        }
      }
      if (changed) this.persist(state);
    });
  }

  async recordDeliveryEvidence(
    agentId: string,
    inputId: string,
    revision: number,
    nativeTurnId: string,
  ): Promise<QueuedInputProjection> {
    return this.withLock(() => {
      this.assertPrivateDir();
      const state = this.loadState();
      const record = state.records.find((entry) => entry.inputId === inputId);
      if (!record) throw new Error("not found");
      if (record.agentId !== agentId) throw new Error("ownership");
      if (record.revision !== revision) throw new Error("revision");
      if (record.status !== "unknown") throw new Error("unknown");
      if (!nativeTurnId) throw new Error("native turn missing");
      record.status = "delivered";
      record.nativeTurnId = nativeTurnId;
      record.settledAt = this.now();
      record.revision += 1;
      this.persist(state);
      return this.project(record);
    });
  }

  /** Diagnostics deliberately omit private prompt/options/actor/origin bytes. */
  diagnosticCount(): { records: number } {
    try {
      const state = this.loadState();
      return { records: state.records.length };
    } catch {
      return { records: -1 };
    }
  }
}
