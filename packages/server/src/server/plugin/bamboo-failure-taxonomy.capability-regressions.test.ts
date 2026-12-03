import { describe, expect, it } from "vitest";
import { AlertTroubleshooterPendingError } from "./alert-troubleshooter-failure-policy.js";
import {
  BambooClosedLoopAuditPendingError,
  classifyBambooFailureCategory,
} from "./bamboo-failure-taxonomy.js";

describe("Bamboo structured failure categories", () => {
  it("does not classify instructional authorization text as a real permission denial", () => {
    const error = new BambooClosedLoopAuditPendingError(
      'Bamboo closed-loop audit not ready: validate_result_dir_failed; needs_rewrite; policy: needs_permission="需要权限授权或补替代证据"',
      {
        blockers: [
          {
            code: "validate_result_dir_failed",
            repair_plan: {
              categories: { needs_permission: [], needs_rewrite: [{ result_id: "123" }] },
              policy: { needs_permission: "需要权限授权或补替代证据" },
            },
          },
        ],
      },
    );
    expect(classifyBambooFailureCategory(error, error.message)).toBe("evidence_validation");
  });
  it("preserves real authorization failures without structured audit classification", () => {
    const error = new Error("缺少 base:record:read 权限");
    expect(classifyBambooFailureCategory(error, error.message)).toBe("authorization");
  });
  it("does not hide a real notification permission failure behind a closed-loop prefix", () => {
    const error = new AlertTroubleshooterPendingError(
      'Bamboo closed-loop audit not ready: notification_close={"success":false,"error":"缺少 im:message:send_as_bot 权限"}',
      "public_closed_loop_audit_blocked",
    );
    expect(classifyBambooFailureCategory(error, error.message)).toBe("authorization");
  });
  it("retains actual notification authorization failures in structured audit data", () => {
    const error = new BambooClosedLoopAuditPendingError(
      "Bamboo closed-loop audit not ready: notification_close failed",
      {
        notification_close: { success: false, error: "缺少 im:message:send_as_bot 权限" },
        blockers: [{ policy: { needs_permission: "需要权限授权或补替代证据" } }],
      },
    );
    expect(classifyBambooFailureCategory(error, error.message)).toBe("authorization");
  });
  it("retains actual authorization blockers nested in a repair plan", () => {
    const error = new BambooClosedLoopAuditPendingError(
      "Bamboo final-drain not ready: validate_result_dir_failed",
      {
        blockers: [
          {
            repair_plan: {
              categories: {
                needs_permission: [{ reason: "missing_scope base:record:read" }],
              },
              policy: { needs_permission: "需要权限授权或补替代证据" },
            },
          },
        ],
      },
    );
    expect(classifyBambooFailureCategory(error, error.message)).toBe("authorization");
  });
});
