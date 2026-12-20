import { z } from "zod";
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
function recoveryOwner(
  record: StoredAgentRecord,
  providerPromptText: string,
): "normal" | "internal" {
  const messages = parseAgentMessages(providerPromptText) ?? [{ source: null }];
  const origin = record.metadata["agent-dock-workbench.origin"] ?? record.metadata.origin;
  const owner = record.metadata["agent-dock-workbench.recoveryOwner"] ?? record.metadata.managedBy;
  const internal =
    record.internal ||
    record.owner ||
    record.background ||
    record.labels.parentAgentId ||
    messages.some((message) => message.source !== null) ||
    ["injected", "maintenance", "handoff", "internal", "scheduled", "schedule"].includes(
      String(origin),
    ) ||
    (owner && owner !== "agent-dock-workbench") ||
    typeof record.metadata.scheduleId === "string";
  return internal ? "internal" : "normal";
}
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
    const owner = recoveryOwner(record, row.providerPromptText!);
    const startedAt = Date.parse(row.timestamp);
    if (!Number.isFinite(startedAt)) return null;
    const lastActivityAt = rows.reduce((latest, entry) => {
      if (entry.turnId !== row.turnId) return latest;
      const timestamp = Date.parse(entry.timestamp);
      return Number.isFinite(timestamp) && timestamp > latest ? timestamp : latest;
    }, startedAt);
    return {
      agentId: record.id,
      workspaceId: record.workspaceId ?? null,
      turnId: row.turnId,
      prompt: row.item.text,
      startedAt,
      lastActivityAt,
      owner,
      origin: owner,
      outcome:
        record.lastTurnOutcome && record.lastTurnOutcome !== "running"
          ? record.lastTurnOutcome
          : "open",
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
    if (record.lastTurnOutcome === "canceled") return "user_stopped";
    if (record.lastTurnOutcome === "completed" || record.lastTurnOutcome === "failed")
      return "outcome_received";
    if ((record.workspaceId ?? null) !== candidate.workspaceId) return "ownership_changed";
    const current = await this.history(record);
    if (!current || current.turnId !== candidate.turnId || current.prompt !== candidate.prompt)
      return "superseded";
    if (current.owner !== "normal") return "internal_owner";
    return null;
  }
}
