import {
  AcceptanceLearningTriggerInputSchema,
  type AcceptanceLearningTriggerInput,
  type ArchiveAccess,
  type ArchiveLearningProposal,
} from "@getpaseo/protocol/knowledge-archive";
import { ArchiveError } from "./archive-access.js";
import type { KnowledgeArchiveService } from "./archive-service.js";

/**
 * The production accepted-task → experience-capture injection point. Manual
 * proposal creation (`proposeLearning`) stays as is; this hook turns an accepted
 * task review into the same sealed proposal, so the parent can call it from the
 * task-acceptance path without reimplementing review evidence checks.
 */
export interface AcceptedTaskEvidence {
  reviewId: string;
  taskId: string;
  verdict: "accepted";
  sourceId: string;
  entryId: string;
  entryRevision: number;
}
export type AcceptedTaskResolver = (reviewId: string) => Promise<AcceptedTaskEvidence | null>;
export type AcceptanceLearningTrigger = (
  access: ArchiveAccess,
  input: AcceptanceLearningTriggerInput,
) => Promise<ArchiveLearningProposal>;

export function createAcceptanceLearningTrigger(
  service: KnowledgeArchiveService,
  resolveAccepted: AcceptedTaskResolver,
): AcceptanceLearningTrigger {
  return async (access, raw) => {
    const input = AcceptanceLearningTriggerInputSchema.parse(raw);
    const evidence = await resolveAccepted(input.reviewId);
    if (
      !evidence ||
      evidence.verdict !== "accepted" ||
      !evidence.taskId ||
      evidence.reviewId !== input.reviewId
    )
      throw new ArchiveError("conflict", "Accepted task review evidence is required");
    return service.learning.propose(access, {
      sourceId: evidence.sourceId,
      entryId: evidence.entryId,
      expectedRevision: evidence.entryRevision,
      reviewId: evidence.reviewId,
      memory: input.memory,
    });
  };
}
