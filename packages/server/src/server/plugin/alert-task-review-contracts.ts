import type { ArgosResultDirectoryValidation } from "./argos-agent-runner.js";
import type { ArgosAgentArtifactPaths } from "./argos-agent-artifact-store.js";
import type { BambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";

export function bambooReviewFiles(paths: BambooAgentArtifactPaths): string[] {
  return [
    paths.workItem,
    paths.investigationResult,
    paths.investigationReport,
    paths.publishDocumentAudit,
    paths.publishSopAudit,
    paths.modelValidationAudit,
  ];
}

export function argosReviewFiles(paths: ArgosAgentArtifactPaths): string[] {
  return [
    paths.workItem,
    paths.preparedAudit,
    paths.investigationResult,
    paths.investigationReport,
    paths.publishDocumentAudit,
    paths.publishTotalSopAudit,
    paths.publishRuleSopAudit,
    paths.preReviewValidationAudit,
  ];
}

export function reviewCoverageBlockers(required: readonly string[], checked: readonly string[]) {
  return required
    .filter((file) => !checked.includes(file))
    .map((file) => `review_did_not_check:${file}`);
}

export function argosPreReviewBlockers(
  validation: ArgosResultDirectoryValidation,
  resultId: string,
): string[] {
  const blockers = validation.per_result_close_readiness[resultId]?.blockers ?? [];
  return blockers.filter((blocker) => blocker !== "missing_review_audit");
}
