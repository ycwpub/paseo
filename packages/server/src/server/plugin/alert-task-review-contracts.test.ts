import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { argosAgentArtifactPaths } from "./argos-agent-artifact-store.js";
import { bambooAgentArtifactPaths } from "./bamboo-agent-artifact-store.js";
import {
  argosPreReviewBlockers,
  argosReviewFiles,
  bambooReviewFiles,
  reviewCoverageBlockers,
} from "./alert-task-review-contracts.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("owning pure review policy", () => {
  it("retains the owning Argos pre-review blocker decisions exactly", () => {
    const validation = {
      success: false,
      total: 1,
      valid: 0,
      invalid: 1,
      results: [],
      per_result_close_readiness: {
        "123": { ready_for_close: false, blockers: ["other", "missing_review_audit", "other"] },
      },
    };
    expect(argosPreReviewBlockers(validation, "123")).toEqual(["other", "other"]);
    expect(argosPreReviewBlockers(validation, "absent")).toEqual([]);
    validation.per_result_close_readiness["123"].blockers = ["missing_review_audit"];
    expect(argosPreReviewBlockers(validation, "123")).toEqual([]);
  });
  it.each(["bamboo", "argos"] as const)(
    "keeps the owning %s canonical list, ordering and omission blockers",
    async (plugin) => {
      const cwd = await mkdtemp(path.join(os.tmpdir(), "review-policy-"));
      roots.push(cwd);
      const input = { workspaceCwd: cwd, queueItemId: "queue", resultId: "123", attempt: 1 };
      const p =
        plugin === "bamboo" ? bambooAgentArtifactPaths(input) : argosAgentArtifactPaths(input);
      const required =
        plugin === "bamboo"
          ? bambooReviewFiles(p as ReturnType<typeof bambooAgentArtifactPaths>)
          : argosReviewFiles(p as ReturnType<typeof argosAgentArtifactPaths>);
      expect(required).toEqual(
        plugin === "bamboo"
          ? [
              p.workItem,
              p.investigationResult,
              p.investigationReport,
              p.publishDocumentAudit,
              (p as ReturnType<typeof bambooAgentArtifactPaths>).publishSopAudit,
              (p as ReturnType<typeof bambooAgentArtifactPaths>).modelValidationAudit,
            ]
          : [
              p.workItem,
              p.preparedAudit,
              p.investigationResult,
              p.investigationReport,
              p.publishDocumentAudit,
              (p as ReturnType<typeof argosAgentArtifactPaths>).publishTotalSopAudit,
              (p as ReturnType<typeof argosAgentArtifactPaths>).publishRuleSopAudit,
              (p as ReturnType<typeof argosAgentArtifactPaths>).preReviewValidationAudit,
            ],
      );
      expect(reviewCoverageBlockers(required, [...required, "extra"])).toEqual([]);
      for (const omitted of required)
        expect(
          reviewCoverageBlockers(
            required,
            required.filter((file) => file !== omitted),
          ),
        ).toEqual([`review_did_not_check:${omitted}`]);
      expect(reviewCoverageBlockers(required, [])).toEqual(
        required.map((file) => `review_did_not_check:${file}`),
      );
    },
  );
});
