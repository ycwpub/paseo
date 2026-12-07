import { describe, expect, it } from "vitest";
import {
  argosEvidenceCategoriesValid,
  notificationVerified,
  originalClaimHash,
  recordedNextAction,
} from "./alert-task-progress-contracts.js";

describe("original structured progress contracts", () => {
  it("requires Argos category corroboration, including auth attribution", () => {
    expect(
      argosEvidenceCategoriesValid({
        attribution_result: "[有效告警]下游依赖异常",
        evidence_items: [
          { category: "metric", source: "metric", summary: "proof" },
          { category: "log", source: "log", summary: "proof" },
        ],
      }),
    ).toBe(true);
    expect(argosEvidenceCategoriesValid({ evidence_items: [{ category: "log" }] })).toBe(false);
    expect(
      argosEvidenceCategoriesValid({
        attribution_result: "[有效告警]下游依赖异常",
        evidence_items: [
          { category: "metric", source: "metric", summary: "proof" },
          { category: "config", source: "config", summary: "proof" },
        ],
      }),
    ).toBe(false);
  });
  it("allows only authoritative Bamboo not-required card and absent original message policy", () => {
    const close = {
      card_update_status: "not_required",
      card_update_reason: "not required",
      message_reply_status: "skipped",
      message_reply_required: false,
      notification_writeback_status: "succeeded",
    };
    expect(notificationVerified("bamboo", close, {}, null)).toBe(true);
    expect(notificationVerified("bamboo", close, {}, "original-message")).toBe(false);
    expect(notificationVerified("bamboo", { ...close, card_update_reason: "" }, {}, null)).toBe(
      false,
    );
    expect(
      notificationVerified(
        "bamboo",
        { ...close, notification_writeback_status: "failed" },
        {},
        null,
      ),
    ).toBe(false);
  });
  it("does not accept Argos arbitrary skipped card or explicit message skip", () => {
    expect(
      notificationVerified(
        "argos",
        {
          card_update_status: "skipped",
          card_update_reason: "optional",
          message_reply_status: "succeeded",
        },
        {},
        null,
      ),
    ).toBe(false);
    expect(
      notificationVerified(
        "argos",
        {
          card_update_status: "succeeded",
          message_reply_status: "skipped",
          message_reply_reason: "extra.message_id empty",
        },
        {},
        null,
      ),
    ).toBe(true);
    expect(
      notificationVerified(
        "argos",
        {
          card_update_status: "succeeded",
          message_reply_status: "skipped",
          message_reply_reason: "skip_message_reply enabled",
        },
        {},
        null,
      ),
    ).toBe(false);
  });
  it("uses deterministic actual claim scope and rejects changed original claim", () => {
    const item = {
      result_id: "123",
      rule_id: "rule",
      record_id: "record",
      message_id: "msg",
      processing_started_at: "now",
    };
    expect(originalClaimHash(item)).toBe(
      originalClaimHash({ processing_started_at: "now", ...item }),
    );
    expect(originalClaimHash(item)).not.toBe(originalClaimHash({ ...item, record_id: "other" }));
  });
  it("maps only structured static original next actions", () => {
    expect(recordedNextAction("notification_repair_required")).toBe("notification_repair_required");
    expect(recordedNextAction("run this secret command")).toBeNull();
    expect(recordedNextAction({ next_action_command: "publish" })).toBeNull();
  });
});
