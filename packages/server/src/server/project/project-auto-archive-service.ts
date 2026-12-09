import type { Logger } from "pino";
import type { StoredAgentRecord } from "../agent/agent-storage.js";
import type { ProjectArchivePolicy } from "./project-auto-archive.js";

const DAY_MS = 86_400_000;
export function isProjectArchiveEligible(record: StoredAgentRecord): boolean {
  return (
    !record.archivedAt &&
    !record.internal &&
    !record.background &&
    record.lastTurnOutcome === "completed" &&
    (record.lastStatus === "idle" || record.lastStatus === "closed") &&
    !record.lastError &&
    !record.larkReplyFailed &&
    record.attentionReason !== "error" &&
    record.attentionReason !== "permission"
  );
}

interface Options {
  records(): Promise<StoredAgentRecord[]>;
  projectFor(record: StoredAgentRecord): Promise<string | null>;
  readPolicy(projectId: string): Promise<ProjectArchivePolicy>;
  isProtected(agentId: string): boolean;
  archive(record: StoredAgentRecord, revalidate: () => Promise<boolean>): Promise<boolean>;
  remove?(record: StoredAgentRecord, revalidate: () => Promise<boolean>): Promise<boolean>;
  afterArchive?(record: StoredAgentRecord): Promise<void>;
  now?: () => number;
  logger: Pick<Logger, "warn">;
  schedule?: (tick: () => void, intervalMs: number) => () => void;
}

/** Deadlines are recomputed from durable updatedAt; no volatile long-duration timers. */
export function createProjectAutoArchive(options: Options) {
  const now = options.now ?? Date.now;
  let stopped = false;
  let started = false;
  let sweeping: Promise<void> | null = null;
  let rerun = false;
  let cancel: (() => void) | undefined;
  function due(record: StoredAgentRecord, policy: ProjectArchivePolicy) {
    return (
      policy.enabled &&
      Number.isSafeInteger(policy.days) &&
      policy.days >= 0 &&
      Number.isFinite(Date.parse(record.updatedAt)) &&
      now() - Date.parse(record.updatedAt) >= policy.days * DAY_MS
    );
  }
  async function collect() {
    if (stopped) return;
    const records = await options.records();
    const policies = new Map<string, Promise<ProjectArchivePolicy>>();
    for (const record of records) {
      if (stopped) break;
      if (!isProjectArchiveEligible(record) || options.isProtected(record.id)) continue;
      try {
        const projectId = await options.projectFor(record);
        if (!projectId) continue;
        let policy = policies.get(projectId);
        if (!policy) {
          policy = options.readPolicy(projectId);
          policies.set(projectId, policy);
        }
        const snapshot = await policy;
        if (!due(record, snapshot)) continue;
        const action = snapshot.action ?? "archive";
        if (action !== "archive" && action !== "delete") continue;
        const revalidate = async () => {
          if (stopped || options.isProtected(record.id)) return false;
          const current = await options.readPolicy(projectId);
          return (
            due(record, current) &&
            (current.action ?? "archive") === action &&
            current.days === snapshot.days &&
            !stopped &&
            !options.isProtected(record.id) &&
            (await options.projectFor(record)) === projectId
          );
        };
        if (action === "delete") {
          await options.remove?.(record, revalidate);
        } else if (await options.archive(record, revalidate)) {
          await options.afterArchive?.(record);
        }
      } catch (err) {
        options.logger.warn({ err, agentId: record.id }, "Project automatic retention failed");
      }
    }
  }
  function sweep(): Promise<void> {
    if (sweeping) return sweeping;
    sweeping = collect().finally(() => {
      sweeping = null;
      if (rerun && !stopped) {
        rerun = false;
        requestSweep();
      }
    });
    return sweeping;
  }
  function requestSweep() {
    if (!started || stopped) return;
    if (sweeping) {
      rerun = true;
      return;
    }
    void sweep().catch((err) => options.logger.warn({ err }, "Project auto archive sweep failed"));
  }
  return {
    sweep,
    requestSweep,
    start() {
      if (started || stopped) return;
      started = true;
      const schedule =
        options.schedule ??
        ((tick, intervalMs) => {
          const timer = setInterval(tick, intervalMs);
          timer.unref();
          return () => clearInterval(timer);
        });
      cancel = schedule(requestSweep, 60_000);
      requestSweep();
    },
    async close() {
      stopped = true;
      rerun = false;
      cancel?.();
      await sweeping;
    },
  };
}
