import {
  ArchiveLearningInputSchema,
  ArchiveLearningDecisionSchema,
  ArchiveLearningProposalSchema,
  ArchiveLearningListSchema,
  ArchiveLearningAuditQuerySchema,
  type ArchiveAccess,
  type ArchiveLearningInput,
  type ArchiveLearningDecision,
  type ArchiveLearningProposal,
  type ArchiveLearningList,
  type ArchiveLearningAuditQuery,
  type ArchiveLearningAudit,
} from "@getpaseo/protocol/knowledge-archive";
import type { DaemonDatabase, ReadSql, WriteSql } from "../database/index.js";
import {
  ArchiveError,
  authorize,
  authorizeScope,
  readSource,
  visibleSources,
  type SerializeArchive,
} from "./archive-access.js";
import { digest } from "./archive-artifacts.js";
import type {
  LearningMemoryAdapter,
  LearningMemoryPlan,
  LearningMemoryReceipt,
} from "./archive-memory-adapter.js";

export interface LearningReviewEvidence {
  reviewId: string;
  taskId: string;
  verdict: string;
  sourceId: string;
  entryId: string;
  entryRevision: number;
}
export interface LearningEvidenceAdapter {
  getReview(access: ArchiveAccess, reviewId: string): Promise<LearningReviewEvidence | null>;
}
export interface ArchiveLearningOptions {
  memory: LearningMemoryAdapter;
  evidence: LearningEvidenceAdapter;
  now?: () => string;
  fault?: (phase: "after-memory-apply" | "after-memory-revoke") => void | Promise<void>;
}
interface Row {
  payload: string;
  plan: string | null;
  receipt: string | null;
}
export class KnowledgeArchiveLearning {
  constructor(
    private readonly database: DaemonDatabase,
    private readonly options: ArchiveLearningOptions | undefined,
    private readonly serialize: SerializeArchive,
  ) {}
  private dependencies(): ArchiveLearningOptions {
    if (!this.options) throw new ArchiveError("disabled", "Learning adapters are not configured");
    return this.options;
  }
  private now(): string {
    return this.options?.now?.() ?? new Date().toISOString();
  }
  private row(sql: ReadSql, id: string): Row {
    const row = sql.get<Row>(
      "SELECT payload, plan, receipt FROM knowledge_archive_learning WHERE id = ?",
      id,
    );
    if (!row) throw new ArchiveError("not-found", "Learning proposal not found");
    return row;
  }
  private parse(row: Row): ArchiveLearningProposal {
    return ArchiveLearningProposalSchema.parse(JSON.parse(row.payload));
  }
  private log(
    sql: WriteSql,
    proposal: ArchiveLearningProposal,
    action: string,
    actorId = proposal.ownerId,
  ): void {
    sql.run(
      "INSERT INTO knowledge_archive_learning_audit(proposal_id, actor_id, action, timestamp, payload_hash, reason_hash) VALUES (?, ?, ?, ?, ?, ?)",
      proposal.id,
      actorId,
      action,
      this.now(),
      proposal.payloadHash,
      proposal.decision ? digest(proposal.decision.reason) : null,
    );
  }
  private save(sql: WriteSql, proposal: ArchiveLearningProposal): void {
    sql.run(
      "UPDATE knowledge_archive_learning SET status = ?, payload = ? WHERE id = ?",
      proposal.status,
      JSON.stringify(proposal),
      proposal.id,
    );
  }
  private allowed(sql: ReadSql, access: ArchiveAccess, proposal: ArchiveLearningProposal): void {
    authorizeScope(access, readSource(sql, proposal.sourceId));
  }
  private entryRevision(sql: ReadSql, sourceId: string, entryId: string, expected: number): void {
    const row = sql.get<{ revision: number }>(
      "SELECT revision FROM knowledge_archive_records WHERE source_id = ? AND entry_id = ?",
      sourceId,
      entryId,
    );
    if (row?.revision !== expected)
      throw new ArchiveError("conflict", "Reviewed archive entry changed");
  }
  private async evidence(
    access: ArchiveAccess,
    input: Pick<ArchiveLearningInput, "reviewId" | "sourceId" | "entryId" | "expectedRevision">,
  ): Promise<LearningReviewEvidence> {
    this.database.read((sql) => {
      authorize(access, readSource(sql, input.sourceId));
      this.entryRevision(sql, input.sourceId, input.entryId, input.expectedRevision);
    });
    const review = await this.dependencies().evidence.getReview(access, input.reviewId);
    if (
      !review ||
      review.verdict !== "accepted" ||
      !review.taskId ||
      review.reviewId !== input.reviewId ||
      review.sourceId !== input.sourceId ||
      review.entryId !== input.entryId ||
      review.entryRevision !== input.expectedRevision
    )
      throw new ArchiveError("conflict", "Accepted task review evidence is required");
    return review;
  }
  async propose(
    access: ArchiveAccess,
    input: ArchiveLearningInput,
  ): Promise<ArchiveLearningProposal> {
    const parsed = ArchiveLearningInputSchema.parse(input);
    return this.serialize(async () => {
      const source = this.database.read((sql) => {
        const current = readSource(sql, parsed.sourceId);
        authorize(access, current);
        return current;
      });
      const id = digest(JSON.stringify([access.ownerId, parsed.reviewId]));
      const payloadHash = digest(JSON.stringify(parsed));
      const existing = this.database.read((sql) =>
        sql.get<Row>(
          "SELECT payload, plan, receipt FROM knowledge_archive_learning WHERE id = ?",
          id,
        ),
      );
      if (existing) {
        const proposal = this.parse(existing);
        if (proposal.payloadHash !== payloadHash)
          throw new ArchiveError("conflict", "Review identity has a different sealed payload");
        return proposal;
      }
      const review = await this.evidence(access, parsed);
      const proposal: ArchiveLearningProposal = {
        id,
        ownerId: access.ownerId,
        scope: source.scope,
        sourceId: source.id,
        entryId: parsed.entryId,
        entryRevision: parsed.expectedRevision,
        reviewId: parsed.reviewId,
        taskId: review.taskId,
        memory: parsed.memory,
        payloadHash,
        revision: 1,
        status: "pending",
        createdAt: this.now(),
        updatedAt: this.now(),
        decision: null,
      };
      this.database.write((sql) => {
        const current = readSource(sql, source.id);
        authorize(access, current);
        if (current.revision !== source.revision)
          throw new ArchiveError("conflict", "Source changed while validating review");
        this.entryRevision(sql, parsed.sourceId, parsed.entryId, parsed.expectedRevision);
        sql.run(
          "INSERT INTO knowledge_archive_learning VALUES (?, ?, ?, ?, ?, ?, NULL, NULL)",
          id,
          access.ownerId,
          source.id,
          parsed.reviewId,
          proposal.status,
          JSON.stringify(proposal),
        );
        this.log(sql, proposal, "proposed");
      });
      return proposal;
    });
  }
  get(access: ArchiveAccess, id: string): ArchiveLearningProposal {
    return this.database.write((sql) => {
      const proposal = this.parse(this.row(sql, id));
      this.allowed(sql, access, proposal);
      this.log(sql, proposal, "read", access.ownerId);
      return proposal;
    });
  }
  list(
    access: ArchiveAccess,
    query: ArchiveLearningList = {},
  ): { items: ArchiveLearningProposal[]; next: string | null } {
    const input = ArchiveLearningListSchema.parse(query);
    const visible = visibleSources(access, input.scope, true);
    const rows = this.database.read((sql) =>
      sql.all<Row>(
        `SELECT l.payload, l.plan, l.receipt FROM knowledge_archive_learning l
      JOIN knowledge_archive_sources s ON s.id = l.source_id WHERE ${visible.clause} AND l.id > ? AND (? IS NULL OR l.status = ?)
      ORDER BY l.id LIMIT ?`,
        ...visible.values,
        input.after ?? "",
        input.status ?? null,
        input.status ?? null,
        input.limit + 1,
      ),
    );
    const items = rows.slice(0, input.limit).map((row) => this.parse(row));
    return { items, next: rows.length > input.limit ? items.at(-1)!.id : null };
  }
  audit(access: ArchiveAccess, query: ArchiveLearningAuditQuery = {}): ArchiveLearningAudit[] {
    const input = ArchiveLearningAuditQuerySchema.parse(query);
    const visible = visibleSources(access, undefined, true);
    return this.database.read((sql) => {
      if (input.proposalId) this.allowed(sql, access, this.parse(this.row(sql, input.proposalId)));
      return sql.all<ArchiveLearningAudit>(
        `SELECT a.sequence, a.proposal_id AS proposalId, a.actor_id AS actorId,
        a.action, a.timestamp, a.payload_hash AS payloadHash, a.reason_hash AS reasonHash
        FROM knowledge_archive_learning_audit a JOIN knowledge_archive_learning l ON l.id = a.proposal_id
        JOIN knowledge_archive_sources s ON s.id = l.source_id WHERE ${visible.clause} AND a.sequence > ?
        AND (? IS NULL OR a.proposal_id = ?) ORDER BY a.sequence LIMIT ?`,
        ...visible.values,
        input.after,
        input.proposalId ?? null,
        input.proposalId ?? null,
        input.limit,
      );
    });
  }
  async decide(
    access: ArchiveAccess,
    input: ArchiveLearningDecision,
  ): Promise<ArchiveLearningProposal> {
    const parsed = ArchiveLearningDecisionSchema.parse(input);
    return this.serialize(async () => {
      let proposal = this.database.read((sql) => {
        const current = this.parse(this.row(sql, parsed.proposalId));
        this.allowed(sql, access, current);
        return current;
      });
      if (JSON.stringify(proposal.decision) === JSON.stringify(parsed)) {
        if (proposal.status === "applying" || proposal.status === "revoking")
          return this.finish(proposal.id);
        return proposal;
      }
      if (
        proposal.revision !== parsed.expectedRevision ||
        !(
          (proposal.status === "pending" && parsed.decision !== "revoke") ||
          (proposal.status === "accepted" && parsed.decision === "revoke")
        )
      )
        throw new ArchiveError("conflict", "Proposal changed or decision is not allowed");
      let plan: LearningMemoryPlan | null = null;
      if (parsed.decision === "accept") {
        await this.evidence(access, {
          sourceId: proposal.sourceId,
          entryId: proposal.entryId,
          expectedRevision: proposal.entryRevision,
          reviewId: proposal.reviewId,
        });
        plan = await this.dependencies().memory.prepare(proposal);
      }
      proposal = {
        ...proposal,
        revision: proposal.revision + 1,
        decision: parsed,
        updatedAt: this.now(),
        status: (
          {
            accept: "applying",
            revoke: "revoking",
            reject: "rejected",
          } as const
        )[parsed.decision],
      };
      this.database.write((sql) => {
        const current = this.parse(this.row(sql, proposal.id));
        this.allowed(sql, access, current);
        if (current.revision !== parsed.expectedRevision)
          throw new ArchiveError("conflict", "Proposal changed while preparing decision");
        if (parsed.decision === "accept") {
          authorize(access, readSource(sql, proposal.sourceId));
          this.entryRevision(sql, proposal.sourceId, proposal.entryId, proposal.entryRevision);
        }
        this.save(sql, proposal);
        if (plan)
          sql.run(
            "UPDATE knowledge_archive_learning SET plan = ? WHERE id = ?",
            JSON.stringify(plan),
            proposal.id,
          );
        this.log(
          sql,
          proposal,
          parsed.decision === "reject" ? "rejected" : `${parsed.decision}-intent`,
          access.ownerId,
        );
      });
      return parsed.decision === "reject" ? proposal : this.finish(proposal.id);
    });
  }
  private async finish(id: string): Promise<ArchiveLearningProposal> {
    const row = this.database.read((sql) => this.row(sql, id));
    const proposal = this.parse(row);
    if (!["applying", "revoking", "forgetting"].includes(proposal.status)) return proposal;
    const plan: LearningMemoryPlan | null = row.plan ? JSON.parse(row.plan) : null;
    let receipt: LearningMemoryReceipt | null = row.receipt ? JSON.parse(row.receipt) : null;
    if (proposal.status === "applying") {
      if (!plan) throw new ArchiveError("conflict", "Learning intent has no memory plan");
      const source = this.database.read((sql) => readSource(sql, proposal.sourceId));
      if (source.ownerId !== proposal.ownerId)
        throw new ArchiveError("forbidden", "Learning source owner changed");
      if (!source.enabled || source.forgotten)
        throw new ArchiveError("disabled", "Source is disabled or forgotten");
      receipt = await this.dependencies().memory.apply(proposal, plan, receipt);
      this.database.write((sql) => {
        const current = this.parse(this.row(sql, id));
        if (current.revision !== proposal.revision || current.status !== proposal.status)
          throw new ArchiveError("conflict", "Learning intent changed during memory operation");
        sql.run(
          "UPDATE knowledge_archive_learning SET receipt = ? WHERE id = ?",
          JSON.stringify(receipt),
          id,
        );
      });
      await this.options?.fault?.("after-memory-apply");
    } else if (plan) {
      await this.dependencies().memory.revoke(proposal.ownerId, plan, receipt);
      await this.options?.fault?.("after-memory-revoke");
    }
    const completed: ArchiveLearningProposal = {
      ...proposal,
      revision: proposal.revision + 1,
      updatedAt: this.now(),
      status: "revoked",
    };
    if (proposal.status === "applying") completed.status = "accepted";
    if (proposal.status === "forgetting") completed.status = "forgotten";
    this.database.write((sql) => {
      const current = this.parse(this.row(sql, id));
      if (current.revision !== proposal.revision || current.status !== proposal.status)
        throw new ArchiveError("conflict", "Learning intent changed during memory operation");
      this.save(sql, completed);
      sql.run(
        "UPDATE knowledge_archive_learning SET receipt = ? WHERE id = ?",
        receipt ? JSON.stringify(receipt) : null,
        id,
      );
      this.log(sql, completed, completed.status);
    });
    return completed;
  }
  markForgotten(sql: WriteSql, sourceId: string): void {
    for (const row of sql.all<Row>(
      "SELECT payload, plan, receipt FROM knowledge_archive_learning WHERE source_id = ?",
      sourceId,
    )) {
      const proposal = this.parse(row);
      if (proposal.status === "forgotten" || proposal.status === "forgetting") continue;
      const updated: ArchiveLearningProposal = {
        ...proposal,
        status: "forgetting",
        revision: proposal.revision + 1,
        updatedAt: this.now(),
        memory: null,
        decision: null,
      };
      this.save(sql, updated);
      this.log(sql, updated, "forget-intent");
    }
  }
  async recoverPending(sourceId?: string): Promise<void> {
    // Keyset pages avoid holding the complete proposal history during recovery.
    let after = "";
    let failure: unknown;
    for (;;) {
      const rows = this.database.read((sql) =>
        sql.all<{ id: string }>(
          `SELECT id FROM knowledge_archive_learning
        WHERE id > ? AND status IN ('applying', 'revoking', 'forgetting') AND (? IS NULL OR source_id = ?) ORDER BY id LIMIT 50`,
          after,
          sourceId ?? null,
          sourceId ?? null,
        ),
      );
      for (const row of rows) {
        try {
          await this.finish(row.id);
        } catch (error) {
          failure ??= error;
        }
      }
      if (rows.length < 50) break;
      after = rows.at(-1)!.id;
    }
    if (failure) throw failure;
  }
}
