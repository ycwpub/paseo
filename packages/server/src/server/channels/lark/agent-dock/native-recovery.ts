import { z } from "zod";
import {
  classifyRecoveryOwner,
  latestRecoveryActivity,
  recoveryCandidateOutcome,
  recoveryOutcomeGuardReason,
} from "@getpaseo/plugin";
import {
  nativeRecoveryCandidateSchema,
  type NativeRecoveryCandidate,
} from "@getpaseo/plugin/server";
import type { AgentStorage, StoredAgentRecord } from "../../../agent/agent-storage.js";
import type { AgentManager } from "../../../agent/agent-manager.js";
import { parseAgentMessages } from "../../../agent/agent-messages/envelope.js";
import { readOptionalFile, StoreOperations } from "../../async-storage.js";
import { writePrivateFileAtomic } from "../../../private-files.js";

const State = z.object({ candidates: z.array(nativeRecoveryCandidateSchema) });
export class NativeWorkbenchRecovery {
  private readonly operations = new StoreOperations();
  private readonly unstampedAtStartup = new Set<string>();
  constructor(
    private readonly file: string,
    private readonly storage: Pick<AgentStorage, "listAll" | "get">,
    private readonly manager: Pick<AgentManager, "getTimelineRows">,
    private readonly eligible: (record: StoredAgentRecord) => Promise<boolean>,
  ) {}

  private async history(record: StoredAgentRecord): Promise<NativeRecoveryCandidate | null> {
    const rows = await this.manager.getTimelineRows(record.id);
    const row = rows
      .toReversed()
      .find(
        (entry) =>
          entry.item.type === "user_message" &&
          !entry.rejected &&
          entry.turnId &&
          entry.providerPromptText !== undefined,
      );
    if (!row?.turnId || row.item.type !== "user_message") return null;
    const messages = parseAgentMessages(row.providerPromptText!) ?? [{ source: null }];
    const owner = classifyRecoveryOwner({
      background: record.background,
      internal: record.internal,
      owner: record.owner,
      parentAgentId: record.labels.parentAgentId,
      metadata: record.metadata,
      injectedMessage: messages.some((message) => message.source !== null),
    });
    const startedAt = Date.parse(row.timestamp);
    if (!Number.isFinite(startedAt)) return null;
    const lastActivityAt = latestRecoveryActivity(rows, row.turnId) ?? startedAt;
    return {
      agentId: record.id,
      workspaceId: record.workspaceId ?? null,
      turnId: row.turnId,
      prompt: row.item.text,
      startedAt,
      lastActivityAt,
      owner,
      origin: owner,
      outcome: recoveryCandidateOutcome(record.lastTurnOutcome),
    };
  }
  async candidates(): Promise<NativeRecoveryCandidate[]> {
    const raw = await readOptionalFile(this.file);
    return raw === null ? [] : State.parse(JSON.parse(raw)).candidates;
  }
  /** Called before native prepareStartup repairs running flags, never inferred from repaired status. */
  async capture(enabled = true): Promise<void> {
    if (!enabled) return;
    await this.operations.run(async () => {
      const saved = await this.candidates();
      const candidates = new Map(
        saved.map((candidate) => [`${candidate.agentId}:${candidate.turnId}`, candidate]),
      );
      for (const record of await this.storage.listAll()) {
        if (
          record.archivedAt ||
          !(await this.eligible(record)) ||
          (!record.resumeOnStartup && record.lastStatus !== "running")
        )
          continue;
        const candidate = await this.history(record);
        if (candidate) {
          const key = `${candidate.agentId}:${candidate.turnId}`;
          candidates.set(key, candidate);
          if (!record.workspaceId) this.unstampedAtStartup.add(key);
        }
      }
      // The native ledger is a bounded restart window, not a second task database.
      await writePrivateFileAtomic(
        this.file,
        JSON.stringify({
          candidates: [...candidates.values()].filter(
            (candidate) =>
              Date.now() - (candidate.lastActivityAt ?? candidate.startedAt) < 86400000,
          ),
        }),
      );
    });
  }
  /** Only native startup's one-time legacy ownership migration may stamp an unowned capture. */
  async reconcileStartupOwnership(): Promise<void> {
    if (!this.unstampedAtStartup.size) return;
    await this.operations.run(async () => {
      const candidates = await this.candidates();
      for (const candidate of candidates) {
        if (!this.unstampedAtStartup.has(`${candidate.agentId}:${candidate.turnId}`)) continue;
        const record = await this.storage.get(candidate.agentId);
        if (record?.workspaceId) candidate.workspaceId = record.workspaceId;
      }
      this.unstampedAtStartup.clear();
      await writePrivateFileAtomic(this.file, JSON.stringify({ candidates }));
    });
  }
  async guard(candidate: NativeRecoveryCandidate): Promise<string | null> {
    const record = await this.storage.get(candidate.agentId);
    if (!record || record.archivedAt || !(await this.eligible(record))) return "agent_unavailable";
    const outcomeReason = recoveryOutcomeGuardReason(record.lastTurnOutcome);
    if (outcomeReason) return outcomeReason;
    if ((record.workspaceId ?? null) !== candidate.workspaceId) return "ownership_changed";
    const current = await this.history(record);
    if (!current || current.turnId !== candidate.turnId || current.prompt !== candidate.prompt)
      return "superseded";
    if (current.owner !== "normal") return "internal_owner";
    return null;
  }
}
