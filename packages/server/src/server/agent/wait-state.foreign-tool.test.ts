import { describe, expect, it } from "vitest";
import type { AgentPermissionRequest } from "@getpaseo/protocol/agent-types";
import {
  AgentWaitTracker,
  clearCanceledAgentWait,
  syncAgentWaitState,
  updateAgentWaitEvent,
} from "./wait-state.js";

function agent() {
  return {
    lifecycle: "running",
    activeTurnId: "current",
    pendingPermissions: new Map<string, AgentPermissionRequest>(),
    waitState: null as ReturnType<AgentWaitTracker["sync"]>,
  };
}

function tool(status: string, livenessEligible?: boolean, turnId = "current") {
  return {
    type: "timeline",
    turnId,
    ...(livenessEligible === undefined ? {} : { livenessEligible }),
    item: { type: "tool_call", callId: "shared", name: "mock.tool", status },
  };
}

describe("owned wait ingestion eligibility", () => {
  it.each(["tracker", "update"] as const)(
    "%s rejects explicit false starts after legacy current-turn fallback",
    (boundary) => {
      const a = agent();
      const tracker = new AgentWaitTracker();
      const sync = (now: number) => {
        if (boundary === "tracker") return tracker.sync(a, now);
        syncAgentWaitState(a, now);
        return a.waitState;
      };
      const initial = sync(1000);
      if (boundary === "tracker") tracker.event(a, tool("running", false), 1500);
      else expect(updateAgentWaitEvent(a, tool("running", false), false, 1500)).toBe(false);
      expect(sync(1500)).toBe(initial);
      expect(initial).toEqual({ reason: "provider", since: new Date(1000).toISOString() });
    },
  );

  it.each(["tracker", "update"] as const)(
    "%s rejects explicit false completions without consuming current same-ID evidence",
    (boundary) => {
      const a = agent();
      const tracker = new AgentWaitTracker();
      const event = (status: string, eligible: boolean, now: number) => {
        if (boundary === "tracker") tracker.event(a, tool(status, eligible), now);
        else return updateAgentWaitEvent(a, tool(status, eligible), false, now);
      };
      const sync = (now: number) => {
        if (boundary === "tracker") return tracker.sync(a, now);
        syncAgentWaitState(a, now);
        return a.waitState;
      };
      sync(1000);
      event("running", true, 1900);
      const owned = sync(1900);
      expect(owned).toEqual({
        reason: "tool",
        detail: "mock.tool",
        since: new Date(1900).toISOString(),
      });
      const changed = event("completed", false, 2100);
      if (boundary === "update") expect(changed).toBe(false);
      expect(sync(2100)).toBe(owned);
      event("completed", true, 2400);
      expect(sync(2400)).toEqual({ reason: "provider", since: new Date(2400).toISOString() });
    },
  );

  it("preserves absent-field legacy starts, duplicates and matching completions", () => {
    const a = agent();
    syncAgentWaitState(a, 1000);
    expect(updateAgentWaitEvent(a, tool("running"), false, 1900)).toBe(true);
    const owned = a.waitState;
    expect(updateAgentWaitEvent(a, tool("running"), false, 2000)).toBe(false);
    expect(a.waitState).toBe(owned);
    expect(updateAgentWaitEvent(a, tool("completed"), false, 2400)).toBe(true);
    expect(a.waitState).toEqual({ reason: "provider", since: new Date(2400).toISOString() });
  });

  it("rejects explicit foreign logical turns even when eligibility is true", () => {
    const a = agent();
    syncAgentWaitState(a, 1000);
    const initial = a.waitState;
    expect(updateAgentWaitEvent(a, tool("running", true, "foreign"), false, 1500)).toBe(false);
    expect(a.waitState).toBe(initial);
    updateAgentWaitEvent(a, tool("running", true), false, 1900);
    const owned = a.waitState;
    expect(updateAgentWaitEvent(a, tool("completed", true, "foreign"), false, 2100)).toBe(false);
    expect(a.waitState).toBe(owned);
  });

  it("ignores history starts and completions with no current membership changes", () => {
    const a = agent();
    syncAgentWaitState(a, 1000);
    expect(updateAgentWaitEvent(a, tool("running", true), true, 1500)).toBe(false);
    expect(a.waitState?.reason).toBe("provider");
    updateAgentWaitEvent(a, tool("running", true), false, 1900);
    const owned = a.waitState;
    expect(updateAgentWaitEvent(a, tool("completed", true), true, 2100)).toBe(false);
    expect(a.waitState).toBe(owned);
  });

  it("keeps cancellation latched against eligible and ineligible late tools", () => {
    const a = agent();
    syncAgentWaitState(a, 1000);
    updateAgentWaitEvent(a, tool("running", true), false, 1900);
    clearCanceledAgentWait(a);
    updateAgentWaitEvent(a, tool("running", false), false, 2100);
    updateAgentWaitEvent(a, tool("running", true), false, 2400);
    expect(a.waitState).toBeNull();
    a.activeTurnId = "next";
    syncAgentWaitState(a, 2800);
    expect(a.waitState).toEqual({ reason: "provider", since: new Date(2800).toISOString() });
  });
});
