import {
  closeSync,
  fstatSync,
  fsyncSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
  type BigIntStats,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { isDeepStrictEqual } from "node:util";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ensurePrivateDirectory } from "../private-files.js";
import type { RecoveryAction } from "./confirmed-recovery.js";
import { RecoveryActionSchema } from "@getpaseo/protocol/confirmed-recovery-messages";
import {
  boundedRecoveryInput,
  recoveryError,
  RECOVERY_ERROR_BYTES,
} from "./confirmed-recovery-bounds.js";
export { RecoveryActionSchema } from "@getpaseo/protocol/confirmed-recovery-messages";

// z.json() rebuilds records and drops own "__proto__" keys. Validate without changing private JSON.
const PrivateJsonSchema = z.custom<z.infer<ReturnType<typeof z.json>>>((value) => {
  try {
    boundedRecoveryInput(value);
    return true;
  } catch {
    return false;
  }
});
const OperationSchema = RecoveryActionSchema.safeExtend({
  originalInput: PrivateJsonSchema.optional(),
  binding: PrivateJsonSchema.optional(),
  restoration: z.enum(["pending", "restored", "failed", "lost"]).optional(),
  restorationError: z.string().max(2000).optional(),
}).strict();
export interface RecoveryRestoration {
  status: "pending" | "restored" | "failed" | "lost";
  error?: string;
}
export const RECOVERY_STORE_BYTES = 8 * 1024 * 1024;
export const RECOVERY_STORE_COUNT = 1024;
export const RecoveryStoreSchema = z
  .object({
    operations: z.array(OperationSchema).max(RECOVERY_STORE_COUNT),
    tombstones: z.array(OperationSchema).max(RECOVERY_STORE_COUNT).optional(),
  })
  .strict()
  .refine(
    (data) => data.operations.length + (data.tombstones?.length ?? 0) <= RECOVERY_STORE_COUNT,
  );
type Operation = z.infer<typeof OperationSchema>;
type StoreData = z.infer<typeof RecoveryStoreSchema>;

function fileIdentity(stat: BigIntStats): string {
  return [
    stat.dev,
    stat.ino,
    stat.size,
    stat.mtimeNs,
    stat.ctimeNs,
    stat.birthtimeNs,
    stat.mode,
  ].join(":");
}

function validatePrivateRows(raw: unknown): void {
  if (!raw || typeof raw !== "object") return;
  for (const rows of [(raw as StoreData).operations, (raw as StoreData).tombstones]) {
    if (!Array.isArray(rows)) continue;
    if (rows.length > RECOVERY_STORE_COUNT) throw new Error("Recovery operation capacity reached");
    for (const row of rows) {
      if (row?.originalInput !== undefined) boundedRecoveryInput(row.originalInput);
      if (row?.binding !== undefined) boundedRecoveryInput(row.binding);
      for (const error of [row?.error, row?.restorationError]) {
        if (typeof error === "string" && Buffer.byteLength(error) > RECOVERY_ERROR_BYTES)
          throw new Error("Recovery error byte limit");
      }
    }
  }
}

const OwnerSchema = z
  .object({
    host: z.string().max(256),
    pid: z.number().int().positive(),
    session: z.string().min(1).max(160),
  })
  .strict();
const LockSchema = z
  .object({
    owner: OwnerSchema,
    resource: z.string().min(1).max(4096),
    operationId: z.string().min(1).max(160),
    nonce: z.string().min(1).max(160),
  })
  .strict();
export type RecoveryLock = z.infer<typeof LockSchema>;
const localOwner = { host: hostname(), pid: process.pid, session: randomUUID() };

export interface RecoveryFileIO {
  write(path: string, data: string): void;
  fileSync(path: string): void;
  rename(from: string, to: string): void;
  directorySync(path: string): void;
}
function syncPath(path: string): void {
  const fd = openSync(path, "r");
  try {
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}
/** Wrap these operations to inject faults against real files, never an in-memory filesystem. */
export const recoveryFileIO: RecoveryFileIO = {
  write: (path, data) => writeFileSync(path, data, { flag: "wx", mode: 0o600 }),
  fileSync: syncPath,
  rename: renameSync,
  directorySync: syncPath,
};
export interface RecoveryStoreOptions {
  now?: () => number;
  io?: RecoveryFileIO;
}

/** All read/claim/result writes share one private transaction; no ambiguous intent is replayed. */
export class ConfirmedRecoveryStore {
  readonly path: string;
  private logicalNow = 0;
  private readonly now: () => number;
  private readonly io: RecoveryFileIO;
  // Only validated identity/deadline metadata is reused, never authoritative private rows.
  private reclamation?: { identity: string | null; deadline: number };
  constructor(home: string, options?: RecoveryStoreOptions) {
    this.path = join(home, "runtime", "confirmed-recovery.json");
    this.now = options?.now ?? (() => this.logicalNow);
    this.io = options?.io ?? recoveryFileIO;
  }
  private read(): StoreData {
    this.reclamation = undefined;
    try {
      const identity = this.currentFileIdentity();
      if (identity === null) {
        this.reclamation = { identity, deadline: Infinity };
        return { operations: [] };
      }
      const fd = openSync(this.path, "r");
      try {
        if (fileIdentity(fstatSync(fd, { bigint: true })) !== identity)
          throw new Error("Recovery store changed during read");
        const bytes = readFileSync(fd, "utf8");
        if (Buffer.byteLength(bytes) > RECOVERY_STORE_BYTES)
          throw new Error("Recovery store byte limit");
        const raw: unknown = JSON.parse(bytes);
        validatePrivateRows(raw);
        const data = RecoveryStoreSchema.parse(raw);
        if (
          fileIdentity(fstatSync(fd, { bigint: true })) !== identity ||
          this.currentFileIdentity() !== identity
        )
          throw new Error("Recovery store changed during read");
        this.reclamation = {
          identity,
          deadline: data.operations.reduce(
            (deadline, row) => Math.min(deadline, row.expiresAt),
            Infinity,
          ),
        };
        return data;
      } finally {
        closeSync(fd);
      }
    } catch (error) {
      this.reclamation = undefined;
      throw error;
    }
  }
  private currentFileIdentity(): string | null {
    try {
      const stat = statSync(this.path, { bigint: true });
      if (stat.size > BigInt(RECOVERY_STORE_BYTES)) throw new Error("Recovery store byte limit");
      return fileIdentity(stat);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
  private acquireLock(adopted?: RecoveryLock): number {
    const lockPath = `${this.path}.lock`;
    try {
      return openSync(lockPath, adopted ? "r" : "wx", 0o600);
    } catch (error) {
      if (adopted || (error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      // A prior owner left a durable ambiguity lock. Resolve it only after proving the
      // owning process is gone; a live or foreign owner keeps the write blocked.
      const existing = this.readLock();
      if (existing && existing.resource === this.path && this.reconcileLock(existing))
        return openSync(lockPath, "wx", 0o600);
      throw error;
    }
  }
  private transaction<T>(
    operationId: string,
    operation: (data: StoreData) => T,
    adopted?: RecoveryLock,
  ): T {
    this.reclamation = undefined;
    ensurePrivateDirectory(dirname(this.path));
    const lockPath = `${this.path}.lock`;
    if (adopted && !isDeepStrictEqual(this.readLock(), adopted))
      throw new Error("Recovery lock ownership changed");
    const lock = this.acquireLock(adopted);
    let visible = !!adopted;
    const temporary = join(dirname(this.path), `.confirmed-recovery.${randomUUID()}`);
    try {
      if (!adopted) {
        writeFileSync(
          lock,
          JSON.stringify({
            owner: localOwner,
            resource: this.path,
            operationId,
            nonce: randomUUID(),
          } satisfies RecoveryLock),
        );
        fsyncSync(lock);
      }
      const data = this.read();
      const result = operation(data);
      const serialized = JSON.stringify(RecoveryStoreSchema.parse(data));
      if (Buffer.byteLength(serialized) > RECOVERY_STORE_BYTES)
        throw new Error("Recovery store byte limit");
      this.io.write(temporary, serialized);
      this.io.fileSync(temporary);
      try {
        this.io.rename(temporary, this.path);
        visible = true;
      } catch (error) {
        // A wrapper may fail after rename; inspect the actual target rather than assuming rollback.
        visible = !!adopted || (!this.exists(temporary) && this.exists(this.path));
        throw error;
      }
      this.io.directorySync(dirname(this.path));
      visible = false;
      return result;
    } finally {
      this.reclamation = undefined;
      closeSync(lock);
      rmSync(temporary, { force: true });
      // A late fault leaves a durable ambiguity marker. Reads must not treat visible success as proof.
      if (!visible) rmSync(lockPath);
    }
  }
  private exists(path: string): boolean {
    try {
      statSync(path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
      throw error;
    }
  }
  private reclaim(data: StoreData, now: number): boolean {
    let changed = false;
    for (let i = data.operations.length - 1; i >= 0; i--) {
      const row = data.operations[i];
      if (row.expiresAt > now) continue;
      data.operations.splice(i, 1);
      if (
        ["intent", "unknown"].includes(row.status) ||
        (row.restoration && row.restoration !== "restored")
      ) {
        const { originalInput: _, ...tombstone } = row;
        (data.tombstones ??= []).push({ ...tombstone, status: "unknown" });
      }
      changed = true;
    }
    return changed;
  }
  prune(): void {
    try {
      if (!this.reclamation || this.currentFileIdentity() !== this.reclamation.identity)
        this.read();
      const deadline = this.reclamation!.deadline;
      if (deadline === Infinity || this.now() < deadline || this.exists(`${this.path}.lock`))
        return;
      this.transaction(randomUUID(), (current) => this.reclaim(current, this.now()));
    } catch (error) {
      this.reclamation = undefined;
      throw error;
    }
  }
  offer(actions: RecoveryAction[], now: number): void {
    this.transaction(randomUUID(), (data) => {
      const rows = data.operations;
      const offered = actions.map((action) =>
        RecoveryActionSchema.parse({
          ...action,
          ...(action.error === undefined ? {} : { error: recoveryError(new Error(action.error)) }),
        }),
      );
      const all = [...rows, ...(data.tombstones ?? [])];
      const ids = new Set(all.map((row) => row.actionId));
      if (ids.size !== all.length) throw new Error("Duplicate recovery action ID");
      for (const action of offered) {
        if (ids.has(action.actionId)) throw new Error("Duplicate recovery action ID");
        ids.add(action.actionId);
      }
      this.reclaim(data, now);
      if (rows.length + (data.tombstones?.length ?? 0) + actions.length > RECOVERY_STORE_COUNT)
        throw new Error("Recovery operation capacity reached");
      rows.push(...offered);
    });
    this.logicalNow = now;
  }
  claim(actionId: string, originalInput: unknown, binding?: unknown): boolean {
    const input = boundedRecoveryInput(originalInput);
    const frozenBinding =
      binding === undefined
        ? undefined
        : boundedRecoveryInput({ ...(boundedRecoveryInput(binding) as object), owner: localOwner });
    return this.transaction(actionId, (data) => {
      const rows = data.operations;
      const row = rows.find((candidate) => candidate.actionId === actionId);
      if (!row || row.status !== "offered" || row.expiresAt <= this.now()) return false;
      if (
        (data.tombstones ?? []).some(
          (other) =>
            other.agentId === row.agentId &&
            other.runtimeGeneration === row.runtimeGeneration &&
            other.requestVersion === row.requestVersion,
        )
      )
        return false;
      row.originalInput = PrivateJsonSchema.parse(input);
      if (frozenBinding !== undefined) {
        row.binding = PrivateJsonSchema.parse(frozenBinding);
        if (row.kind === "once") row.restoration = "pending";
      }
      row.status = "intent";
      for (const sibling of rows) {
        if (
          sibling !== row &&
          sibling.status === "offered" &&
          sibling.agentId === row.agentId &&
          sibling.runtimeGeneration === row.runtimeGeneration &&
          sibling.requestVersion === row.requestVersion
        )
          sibling.status = "expired";
      }
      return true;
    });
  }
  result(action: RecoveryAction, restoreFixed = false): RecoveryAction {
    return this.transaction(action.actionId, (data) => {
      const rows = data.operations;
      const index = rows.findIndex((row) => row.actionId === action.actionId);
      if (index < 0) throw new Error("Recovery operation missing");
      if (rows[index].status !== "intent")
        throw new Error("Recovery receipt does not own an intent");
      const parsed = RecoveryActionSchema.parse({
        ...action,
        ...(action.error === undefined ? {} : { error: recoveryError(new Error(action.error)) }),
      });
      const previous = rows[index];
      const { status: _status, nativeTurnId: _turn, error: _error, ...identity } = parsed;
      const {
        originalInput: _input,
        binding: _binding,
        restoration: _restore,
        restorationError: _restoreError,
        status: _oldStatus,
        ...priorIdentity
      } = previous;
      const same =
        previous.binding !== undefined
          ? isDeepStrictEqual(identity, priorIdentity)
          : [
              "actionId",
              "agentId",
              "runtimeGeneration",
              "turnId",
              "pendingToken",
              "requestVersion",
            ].every(
              (key) =>
                identity[key as keyof typeof identity] ===
                priorIdentity[key as keyof typeof priorIdentity],
            );
      if (!same) throw new Error("Recovery receipt binding mismatch");
      rows[index] = { ...previous, ...parsed };
      if (restoreFixed) {
        if (parsed.kind !== "fixed" || parsed.status !== "accepted" || !previous.binding)
          throw new Error("Recovery fixed restoration binding mismatch");
        rows[index].restoration = "pending";
      }
      return this.publicAction(rows[index]);
    });
  }
  get(agentId: string, actionId: string): RecoveryAction | null {
    this.prune();
    const data = this.read();
    const row = [...data.operations, ...(data.tombstones ?? [])].find(
      (candidate) => candidate.agentId === agentId && candidate.actionId === actionId,
    );
    if (!row) return null;
    const action = this.publicAction(row);
    const lock = this.readLock();
    return {
      ...action,
      status:
        action.status === "intent" ||
        ((lock?.operationId === actionId || (!lock && this.exists(`${this.path}.lock`))) &&
          ["accepted", "waiting"].includes(action.status))
          ? "unknown"
          : action.status,
    };
  }
  private publicAction(row: Operation): RecoveryAction {
    const {
      originalInput: _,
      binding: _binding,
      restoration: _restoration,
      restorationError: _restoreError,
      ...action
    } = row;
    return action;
  }
  getRestoration(agentId: string, actionId: string): RecoveryRestoration | null {
    this.prune();
    const data = this.read();
    const row = [...data.operations, ...(data.tombstones ?? [])].find(
      (candidate) => candidate.agentId === agentId && candidate.actionId === actionId,
    );
    if (!row?.restoration) return null;
    const lock = this.readLock();
    return {
      status:
        lock?.operationId === actionId || (!lock && this.exists(`${this.path}.lock`))
          ? "pending"
          : row.restoration,
      ...(row.restorationError === undefined ? {} : { error: row.restorationError }),
    };
  }
  readLock(): RecoveryLock | null {
    try {
      if (statSync(`${this.path}.lock`).size > 8192) return null;
      const parsed = LockSchema.safeParse(JSON.parse(readFileSync(`${this.path}.lock`, "utf8")));
      return parsed.success ? parsed.data : null;
    } catch {
      return null;
    }
  }
  /** Exact original binding and locally proven process absence, never lock age or a caller assertion. */
  reconcileLock(expected: RecoveryLock): boolean {
    const lock = this.readLock();
    if (
      !lock ||
      !isDeepStrictEqual(lock, expected) ||
      lock.resource !== this.path ||
      lock.owner.host !== hostname()
    )
      return false;
    try {
      process.kill(lock.owner.pid, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false;
    }
    const gatePath = `${this.path}.reconcile`;
    let gate: number;
    try {
      gate = openSync(gatePath, "wx", 0o600);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    try {
      if (!isDeepStrictEqual(this.readLock(), expected)) return false;
      // Retire only the original result; reconciliation is not native acceptance.
      this.transaction(
        lock.operationId,
        (current) => {
          const original = [...current.operations, ...(current.tombstones ?? [])].find(
            (candidate) => candidate.actionId === lock.operationId,
          );
          if (original && ["intent", "accepted", "waiting"].includes(original.status))
            original.status = "unknown";
        },
        expected,
      );
      return true;
    } finally {
      closeSync(gate);
      rmSync(gatePath);
    }
  }
  restoration(
    agentId: string,
    actionId: string,
    status: RecoveryRestoration["status"],
    error?: unknown,
  ): void {
    this.transaction(actionId, (data) => {
      const row = [...data.operations, ...(data.tombstones ?? [])].find(
        (candidate) => candidate.agentId === agentId && candidate.actionId === actionId,
      );
      if (!row || !row.restoration) throw new Error("Recovery restoration missing");
      if (row.restoration === "lost" && status !== "lost")
        throw new Error("Recovery restoration ownership lost");
      row.restoration = status;
      if (error !== undefined) row.restorationError = recoveryError(error);
      else delete row.restorationError;
    });
  }
  pendingRestorations(agentId: string): RecoveryAction[] {
    this.prune();
    const data = this.read();
    const lock = this.readLock();
    const ambiguous = !lock && this.exists(`${this.path}.lock`);
    return [...data.operations, ...(data.tombstones ?? [])]
      .filter(
        (row) =>
          row.agentId === agentId &&
          row.restoration &&
          (row.restoration !== "restored" || ambiguous || lock?.operationId === row.actionId),
      )
      .map((row) => this.publicAction(row));
  }
  hasUnresolved(agentId: string, turnId: string): boolean {
    this.prune();
    const data = this.read();
    return [...data.operations, ...(data.tombstones ?? [])].some(
      (row) =>
        row.agentId === agentId &&
        row.turnId === turnId &&
        (["intent", "unknown", "accepted"].includes(row.status) ||
          (this.readLock()?.operationId === row.actionId && row.status === "waiting")),
    );
  }
}
