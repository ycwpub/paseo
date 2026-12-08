import { describe, expect, it } from "vitest";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { copyAgentStreamEvent, hideAgentStreamMetadata } from "./stream-metadata.js";
import { freezeAgentAccountingSample } from "../usage/accounting-sample-freeze.js";

describe("internal stream metadata copies", () => {
  it("preserves negative eligibility across owned identity and timeline copies", () => {
    const event: AgentStreamEvent = {
      type: "timeline",
      provider: "codex",
      livenessEligible: false,
      item: { type: "error", message: "retry" },
    };
    hideAgentStreamMetadata(event, ["livenessEligible"]);
    const copy = copyAgentStreamEvent(event, { turnId: "logical" });
    expect(copy).toMatchObject({ turnId: "logical", livenessEligible: false });
    expect(Object.keys(copy)).not.toContain("livenessEligible");
    expect(JSON.parse(JSON.stringify(copy))).toEqual({
      type: "timeline",
      provider: "codex",
      turnId: "logical",
      item: { type: "error", message: "retry" },
    });
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
  });

  it("snapshots hidden terminal samples without exposing or retaining the mutable producer sample", () => {
    const event: AgentStreamEvent = {
      type: "turn_canceled",
      provider: "opencode",
      turnId: "logical",
      accountingSample: { turnId: "logical", unknownCoverage: true, observations: [] },
    };
    hideAgentStreamMetadata(event, ["accountingSample"]);
    const frozen = freezeAgentAccountingSample(event);
    const staged = copyAgentStreamEvent(frozen);
    event.accountingSample!.turnId = "mutated";
    expect(staged).toMatchObject({
      accountingSample: { turnId: "logical", unknownCoverage: true, observations: [] },
    });
    expect(Object.keys(staged)).not.toContain("accountingSample");
    expect(JSON.parse(JSON.stringify(staged))).not.toHaveProperty("accountingSample");
    expect("accountingSample" in staged).toBe(true);
    expect(staged).not.toBe(event);
  });

  it("keeps existing enumerable evidence and permits an explicit owned patch", () => {
    const event: AgentStreamEvent = {
      type: "timeline",
      provider: "codex",
      livenessEligible: true,
      livenessProgressOrdinal: 4,
      item: { type: "compaction", status: "completed" },
    };
    const copy = copyAgentStreamEvent(event);
    expect(structuredClone(copy)).toEqual(event);
    hideAgentStreamMetadata(event, ["livenessEligible", "livenessProgressOrdinal"]);
    const patched = copyAgentStreamEvent(event, { livenessEligible: false });
    expect(patched.livenessEligible).toBe(false);
    expect(patched.livenessProgressOrdinal).toBe(4);
    expect(Object.keys(patched)).not.toContain("livenessProgressOrdinal");
  });
});
