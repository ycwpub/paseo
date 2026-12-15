import { randomUUID } from "node:crypto";
import {
  mkdir,
  open,
  readFile,
  realpath,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { UsageTaskTypeSchema } from "@getpaseo/protocol/usage/usage-scope-messages";
import { writePrivateFileAtomic } from "../private-files.js";
import { ensurePrivateDirectoryAsync } from "../private-directory.js";
import { normalizeNativeUsage, markNativeCoverageUnknown } from "./native-usage-normalizer.js";
import {
  NativeAccountingSchema,
  NativeUsageCursorSchema,
  NativeUsageSampleSchema,
  NATIVE_CURSOR_LIMIT,
} from "./native-usage-sample.js";
import {
  analyzeUsage,
  INVOCATION_ROW_LIMIT,
  type UsageQuery,
  type UsageReport,
} from "./usage-analytics.js";
import {
  AccountedContributionSchema,
  CostTrackingSchema,
  MonthlyAggregateSchema,
  accountInvocationCost,
  prepareMonthlyAccounting,
  monthlyBudgetView,
  type MonthlyBudgetView,
  MonthlyBudgetSchema,
  BudgetAlertSchema,
  BUDGET_ALERT_LIMIT,
  recordBudgetAlerts,
  claimBudgetAlert,
  markBudgetAlert,
  type BudgetAlert,
  type MonthlyBudget,
  BUDGET_THRESHOLD_HISTORY_LIMIT,
  BudgetThresholdHistoryLimitError,
  utcMonth,
} from "./monthly-budget.js";

const identity = z.string().min(1).max(512);
export const InvocationScopeSchema = z.enum(["agent", "session", "bot", "user", "workspace"]);
export type InvocationScope = z.infer<typeof InvocationScopeSchema>;
const limitSchema = z.object({
  scope: InvocationScopeSchema,
  subject: identity,
  maxCalls: z.number().int().min(0).max(1_000_000_000),
  windowMs: z
    .number()
    .int()
    .min(1000)
    .max(365 * 24 * 60 * 60 * 1000),
});
export type InvocationLimit = z.infer<typeof limitSchema>;
const attributionSchema = z.object({
  invocationId: identity,
  agentId: identity,
  provider: identity,
  model: identity.optional(),
  sessionId: identity.optional(),
  botId: identity.optional(),
  userId: identity.optional(),
  workspaceId: identity.optional(),
  chatId: identity.optional(),
  threadId: identity.optional(),
  projectId: identity.optional(),
  projectName: identity.optional(),
  botName: identity.optional(),
  taskId: identity.optional(),
  taskType: UsageTaskTypeSchema.optional(),
  taskName: identity.optional(),
});
export type InvocationAttribution = z.infer<typeof attributionSchema>;
const usageSchema = z.object({
  inputTokens: z.number().nonnegative().optional(),
  cachedInputTokens: z.number().nonnegative().optional(),
  cachedWriteTokens: z.number().nonnegative().optional(),
  outputTokens: z.number().nonnegative().optional(),
  totalCostUsd: z.number().nonnegative().optional(),
});
export type InvocationUsage = z.infer<typeof usageSchema>;
const rowSchema = attributionSchema.extend({
  startedAt: z.number(),
  completedAt: z.number().optional(),
  turnId: identity.optional(),
  status: z.enum(["started", "completed", "failed", "canceled", "rejected"]),
  usage: usageSchema.optional(),
  nativeAccounting: NativeAccountingSchema.optional(),
  rejection: z.string().optional(),
  accountedContribution: AccountedContributionSchema.optional(),
  reservations: z
    .array(
      z.object({
        scope: InvocationScopeSchema,
        subject: identity,
        windowStart: z.number(),
        windowMs: z.number(),
        generation: identity.optional(),
      }),
    )
    .optional(),
});
export type InvocationRow = z.infer<typeof rowSchema>;
const counterSchema = z.object({
  scope: InvocationScopeSchema,
  subject: identity,
  windowStart: z.number(),
  windowMs: z.number(),
  used: z.number().int().nonnegative(),
  generation: identity.optional(),
});
const stateSchema = z.object({
  version: z.literal(1),
  limits: z.array(limitSchema).max(256),
  counters: z.array(counterSchema).max(256),
  rows: z.array(rowSchema).max(5000),
  retention: z.object({ evictedRows: z.number().int().nonnegative().nullable() }).optional(),
  costTracking: CostTrackingSchema.optional(),
  monthlyAggregates: z.array(MonthlyAggregateSchema).max(24).optional(),
  monthlyBudget: MonthlyBudgetSchema.optional(),
  budgetAlerts: z.array(BudgetAlertSchema).max(BUDGET_ALERT_LIMIT).optional(),
  nativeUsageCursors: z.array(NativeUsageCursorSchema).max(NATIVE_CURSOR_LIMIT).optional(),
});
export type InvocationLedgerSnapshot = z.infer<typeof stateSchema>;
export {
  attributionSchema as InvocationAttributionSchema,
  usageSchema as InvocationUsageSchema,
  rowSchema as InvocationRowSchema,
  stateSchema as InvocationLedgerStateSchema,
};

export class InvocationLimitError extends Error {
  constructor(readonly limit: InvocationLimit) {
    super(
      `调用次数已达上限：${limit.scope} ${limit.subject}，每 ${limit.windowMs / 1000} 秒最多 ${limit.maxCalls} 次`,
    );
    this.name = "InvocationLimitError";
  }
}

function subjectFor(scope: InvocationScope, input: InvocationAttribution) {
  return input[`${scope}Id` as "agentId" | "sessionId" | "botId" | "userId" | "workspaceId"];
}
function sameSubject(
  left: { scope: string; subject: string },
  right: { scope: string; subject: string },
) {
  return left.scope === right.scope && left.subject === right.subject;
}
function isDeadOwner(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
  return false;
}

// All ledger instances in this process share admission to the same physical directory.
// Local waiting must not consume the deadline reserved for an external process's lock.
const transactionTails = new Map<string, Promise<void>>();

/** Bounded private audit log and cross-process atomic admission counters. */
export class InvocationLedger {
  private readonly file: string;
  private readonly lock: string;
  private readonly directory: string;
  private directoryReady: Promise<string> | null = null;
  constructor(
    paseoHome: string,
    private readonly now: () => number = Date.now,
  ) {
    const directory = join(paseoHome, "usage");
    this.directory = directory;
    this.file = join(directory, "invocations.json");
    this.lock = `${this.file}.lock`;
  }
  private initializeDirectory(): Promise<string> {
    this.directoryReady ??= ensurePrivateDirectoryAsync(this.directory).then(() =>
      realpath(this.directory),
    );
    return this.directoryReady;
  }
  private async read(): Promise<InvocationLedgerSnapshot> {
    try {
      await this.initializeDirectory();
      return stateSchema.parse(JSON.parse(await readFile(this.file, "utf8")));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return { version: 1, limits: [], counters: [], rows: [], retention: { evictedRows: 0 } };
      }
      throw new Error("无法读取调用账本；已阻止调用以保护限额", { cause: error });
    }
  }
  private async removeRecoveryGuard(path: string, owner?: string): Promise<void> {
    if (owner) await rm(join(path, owner), { force: true });
    try {
      // A replacement owner is atomically published as a nonempty directory.
      await rmdir(path);
    } catch (error) {
      if (["ENOENT", "ENOTEMPTY", "EEXIST"].includes((error as NodeJS.ErrnoException).code ?? ""))
        return;
      throw error;
    }
  }
  private async recoverAbandonedGuard(path: string): Promise<void> {
    try {
      const entries = await readdir(path, { withFileTypes: true });
      if (!entries.length) {
        if (Date.now() - (await stat(path)).mtimeMs > 5000) await this.removeRecoveryGuard(path);
      } else if (entries.length === 1 && entries[0]!.isFile()) {
        const owner = entries[0]!.name;
        const match = /^owner-(\d+)-[0-9a-f-]+$/.exec(owner);
        if (match && isDeadOwner(Number(match[1]))) await this.removeRecoveryGuard(path, owner);
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "ENOENT") return;
      if (code !== "ENOTDIR") throw error;
      // Legacy guards were empty files. unlink cannot remove a new directory owner.
      try {
        const info = await stat(path);
        if (info.isFile() && Date.now() - info.mtimeMs > 5000) await unlink(path);
      } catch (legacyError) {
        if (
          !["ENOENT", "EISDIR", "EPERM"].includes((legacyError as NodeJS.ErrnoException).code ?? "")
        )
          throw legacyError;
      }
    }
  }
  private async recoverAbandonedLock(): Promise<void> {
    const path = `${this.lock}.recovery`;
    await this.recoverAbandonedGuard(path);
    const owner = `owner-${process.pid}-${randomUUID()}`;
    const staging = `${path}.${owner}`;
    await mkdir(staging, { mode: 0o700 });
    try {
      await writeFile(join(staging, owner), "", { mode: 0o600 });
      try {
        // Publishing ownership and acquiring the guard are a single filesystem operation.
        await rename(staging, path);
      } catch (error) {
        if (
          ["EEXIST", "ENOTEMPTY", "ENOTDIR", "EISDIR"].includes(
            (error as NodeJS.ErrnoException).code ?? "",
          )
        )
          return;
        throw error;
      }
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    try {
      const pid = Number(await readFile(this.lock, "utf8"));
      if (Number.isSafeInteger(pid) && pid > 0) {
        if (isDeadOwner(pid)) await rm(this.lock, { force: true });
      } else if (Date.now() - (await stat(this.lock)).mtimeMs > 5000) {
        await rm(this.lock, { force: true });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    } finally {
      await this.removeRecoveryGuard(path, owner);
    }
  }
  private async transaction<T>(
    mutate: (state: InvocationLedgerSnapshot, now: number) => T,
  ): Promise<T> {
    const directory = await this.initializeDirectory();
    const previous = transactionTails.get(directory) ?? Promise.resolve();
    let release!: () => void;
    const completed = new Promise<void>((resolve) => {
      release = resolve;
    });
    transactionTails.set(directory, completed);
    await previous;
    try {
      return await this.transactionWithLock(mutate);
    } finally {
      if (transactionTails.get(directory) === completed) transactionTails.delete(directory);
      release();
    }
  }
  private async transactionWithLock<T>(
    mutate: (state: InvocationLedgerSnapshot, now: number) => T,
  ): Promise<T> {
    const deadline = Date.now() + 5000;
    let handle;
    for (;;) {
      try {
        handle = await open(this.lock, "wx", 0o600);
        await handle.writeFile(String(process.pid));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        await this.recoverAbandonedLock();
        if (Date.now() >= deadline) throw new Error("调用账本正忙，请重试", { cause: error });
        await delay(15);
      }
    }
    try {
      const state = await this.read();
      const now = this.now();
      // Legacy reservations have no proven generation and must not refund a migrated counter.
      for (const counter of state.counters) counter.generation ??= randomUUID();
      prepareMonthlyAccounting(state, now);
      const result = mutate(state, now);
      recordBudgetAlerts(state, now);
      await writePrivateFileAtomic(this.file, JSON.stringify(stateSchema.parse(state)));
      return result;
    } finally {
      await handle.close();
      await rm(this.lock, { force: true });
    }
  }
  snapshot(): Promise<InvocationLedgerSnapshot> {
    return this.read();
  }
  async report(query: UsageQuery): Promise<UsageReport> {
    return analyzeUsage(await this.read(), query);
  }
  getBudget(): Promise<MonthlyBudgetView> {
    return this.transaction((state, now) => monthlyBudgetView(state, now));
  }
  setBudget(value: MonthlyBudget): Promise<void> {
    const budget = MonthlyBudgetSchema.parse(value);
    budget.thresholds.sort((a, b) => a - b);
    return this.transaction((state, now) => {
      const period = utcMonth(now);
      const month = state.monthlyAggregates!.find((entry) => entry.period === period);
      const thresholds = new Set([...(month?.crossedThresholds ?? []), ...budget.thresholds]);
      // Reject configuration, never erase dedupe evidence or block ordinary accounting writes.
      if (thresholds.size > BUDGET_THRESHOLD_HISTORY_LIMIT)
        throw new BudgetThresholdHistoryLimitError(period);
      state.monthlyBudget = budget;
      if (month) month.budgetPolicy = budget;
    });
  }
  clearBudget(): Promise<void> {
    return this.transaction((state, now) => {
      delete state.monthlyBudget;
      const month = state.monthlyAggregates!.find((entry) => entry.period === utcMonth(now));
      if (month) month.budgetPolicy = null;
    });
  }
  getBudgetAlerts(): Promise<BudgetAlert[]> {
    return this.transaction((state) => state).then((state) => state.budgetAlerts!);
  }
  claimBudgetAlert(id: string): Promise<BudgetAlert | null> {
    return this.transaction((state, now) => claimBudgetAlert(state, id, now));
  }
  markBudgetAlertPresented(id: string): Promise<void> {
    return this.transaction((state, now) => markBudgetAlert(state, id, "presented", now));
  }
  markBudgetAlertUnknown(id: string): Promise<void> {
    return this.transaction((state, now) => markBudgetAlert(state, id, "unknown", now));
  }
  setLimit(value: InvocationLimit): Promise<void> {
    const limit = limitSchema.parse(value);
    return this.transaction((state) => {
      state.limits = state.limits.filter((entry) => !sameSubject(entry, limit));
      state.limits.push(limit);
      state.counters = state.counters.filter(
        (entry) => !sameSubject(entry, limit) || entry.windowMs === limit.windowMs,
      );
    });
  }
  removeLimit(scope: InvocationScope, subject: string): Promise<void> {
    const key = { scope: InvocationScopeSchema.parse(scope), subject: identity.parse(subject) };
    return this.transaction((state) => {
      state.limits = state.limits.filter((entry) => !sameSubject(entry, key));
      state.counters = state.counters.filter((entry) => !sameSubject(entry, key));
    });
  }
  async begin(value: InvocationAttribution): Promise<void> {
    const input = attributionSchema.parse(value);
    const rejection = await this.transaction((state, now) => {
      const existing = state.rows.find((row) => row.invocationId === input.invocationId);
      if (existing) {
        if (existing.agentId !== input.agentId) throw new Error("调用 ID 已属于另一个 Agent");
        return existing.status === "rejected"
          ? limitSchema.parse(JSON.parse(existing.rejection!))
          : null;
      }
      const counters = state.limits
        .filter((limit) => subjectFor(limit.scope, input) === limit.subject)
        .map((limit) => {
          const windowStart = Math.floor(now / limit.windowMs) * limit.windowMs;
          const counter = state.counters.find((entry) => sameSubject(entry, limit));
          return {
            limit,
            counter:
              counter?.windowStart === windowStart && counter.windowMs === limit.windowMs
                ? counter
                : {
                    scope: limit.scope,
                    subject: limit.subject,
                    windowMs: limit.windowMs,
                    windowStart,
                    used: 0,
                    generation: randomUUID(),
                  },
          };
        });
      const rejected = counters.find(({ limit, counter }) => counter.used >= limit.maxCalls)?.limit;
      const row: InvocationRow = {
        ...input,
        startedAt: now,
        status: rejected ? "rejected" : "started",
        ...(rejected ? { completedAt: now, rejection: JSON.stringify(rejected) } : {}),
        ...(!rejected
          ? {
              reservations: counters.map(({ counter }) => ({
                scope: counter.scope,
                subject: counter.subject,
                windowStart: counter.windowStart,
                windowMs: counter.windowMs,
                generation: counter.generation,
              })),
            }
          : {}),
      };
      // Preserve active calls. Completed rows are retained up to the documented audit bound.
      if (state.rows.length >= INVOCATION_ROW_LIMIT) {
        const removable = state.rows.findIndex((entry) => entry.status !== "started");
        if (removable < 0) throw new Error("调用账本活跃调用过多");
        state.rows.splice(removable, 1);
        state.retention ??= { evictedRows: null };
        if (state.retention.evictedRows !== null) state.retention.evictedRows++;
      }
      state.rows.push(row);
      accountInvocationCost(state, row);
      if (!rejected) {
        for (const { limit, counter } of counters) {
          counter.used++;
          state.counters = state.counters.filter((entry) => !sameSubject(entry, limit));
          state.counters.push(counter);
        }
      }
      return rejected ?? null;
    });
    if (rejection) throw new InvocationLimitError(rejection);
  }
  update(
    invocationId: string,
    patch: {
      turnId?: string;
      sessionId?: string;
      model?: string;
      usage?: z.infer<typeof usageSchema>;
    },
  ): Promise<void> {
    return this.transaction((state) => {
      const row = state.rows.find((entry) => entry.invocationId === invocationId);
      if (!row || row.status === "rejected") return;
      if (patch.turnId) row.turnId = identity.parse(patch.turnId);
      if (patch.sessionId) row.sessionId = identity.parse(patch.sessionId);
      if (patch.model !== undefined) row.model = identity.parse(patch.model);
      if (patch.usage) row.usage = usageSchema.parse(patch.usage);
      accountInvocationCost(state, row);
    });
  }
  recordSample(
    invocationId: string,
    sample: unknown,
    association?: { turnId: string; sessionId?: string },
  ): Promise<void> {
    // Parse now so callers cannot mutate a sample while its write waits for the lock.
    const parsed = NativeUsageSampleSchema.safeParse(sample);
    const frozen = parsed.success ? parsed.data : null;
    const scope = association ? { ...association } : undefined;
    return this.transaction((state, now) => {
      const row = state.rows.find((entry) => entry.invocationId === invocationId);
      if (!row || row.status !== "started") return;
      if (scope) {
        row.turnId ??= identity.parse(scope.turnId);
        if (scope.sessionId) row.sessionId ??= identity.parse(scope.sessionId);
      }
      normalizeNativeUsage(state, row, frozen, now);
      accountInvocationCost(state, row);
    });
  }
  recordContextExclusion(
    invocationId: string,
    association?: { turnId: string; sessionId?: string },
  ): Promise<void> {
    return this.transaction((state) => {
      const row = state.rows.find((entry) => entry.invocationId === invocationId);
      if (!row || row.status !== "started") return;
      if (
        association &&
        (row.turnId !== association.turnId ||
          (row.sessionId && association.sessionId && row.sessionId !== association.sessionId))
      )
        return;
      row.nativeAccounting ??= { observations: [], unknownCoverage: false };
      row.nativeAccounting.contextExcluded = true;
    });
  }
  markCoverageUnknown(invocationId: string): Promise<void> {
    return this.transaction((state) => {
      const row = state.rows.find((entry) => entry.invocationId === invocationId);
      if (!row || row.status !== "started") return;
      markNativeCoverageUnknown(row);
      accountInvocationCost(state, row);
    });
  }
  releaseAdmission(invocationId: string): Promise<void> {
    return this.transaction((state, now) => {
      const row = state.rows.find((entry) => entry.invocationId === invocationId);
      if (!row || row.status !== "started") return;
      for (const reservation of row.reservations ?? []) {
        const counter = state.counters.find(
          (entry) =>
            sameSubject(entry, reservation) &&
            reservation.generation !== undefined &&
            entry.generation === reservation.generation &&
            entry.windowStart === reservation.windowStart &&
            entry.windowMs === reservation.windowMs,
        );
        if (counter) counter.used = Math.max(0, counter.used - 1);
      }
      row.status = "canceled";
      row.completedAt = now;
      row.reservations = [];
    });
  }
  finish(
    invocationId: string,
    status: "completed" | "failed" | "canceled",
    usage?: z.infer<typeof usageSchema>,
  ): Promise<void> {
    return this.transaction((state, now) => {
      const row = state.rows.find((entry) => entry.invocationId === invocationId);
      if (!row || row.status !== "started") return;
      row.status = status;
      row.completedAt = now;
      if (usage) row.usage = usageSchema.parse(usage);
      accountInvocationCost(state, row);
    });
  }
}
