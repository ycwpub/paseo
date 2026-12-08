import { describe, expect, it, vi } from "vitest";
import {
  RunLivenessTracker,
  RUN_LIVENESS_LIMIT,
  RUN_LIVENESS_TTL_MS,
  type LivenessAgent,
} from "./run-liveness.js";
import { AgentRunState } from "./agent-run-state.js";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { AgentWaitTracker } from "./wait-state.js";

function fixture(enabled = true) {
  let now = 1000;
  let tick!: () => void;
  const agents = new Map<string, LivenessAgent>();
  const publish = vi.fn();
  const remind = vi.fn();
  const timers = {
    setInterval: vi.fn((callback: () => void) => {
      tick = callback;
      return {};
    }),
    clearInterval: vi.fn(),
  };
  const tracker = new RunLivenessTracker(
    { enabled, inactivityMs: 1000, checkIntervalMs: 100, now: () => now, timers },
    (id) => agents.get(id),
    publish,
    remind,
  );
  const add = (id: string) => {
    const agent: LivenessAgent = {
      id,
      session: {},
      activeTurnId: null,
      pendingPermissions: new Map(),
      pendingForegroundTurn: new AgentRunState().createPendingRun(id),
    };
    agents.set(id, agent);
    return agent;
  };
  const agent = add("agent");
  tracker.begin(agent, agent.pendingForegroundTurn);
  tracker.bind(agent, "turn");
  agent.activeTurnId = "turn";
  const content = (text: string, turnId = "turn"): AgentStreamEvent => ({
    type: "timeline",
    provider: "codex",
    turnId,
    item: { type: "assistant_message", text },
  });
  return {
    tracker,
    agent,
    add,
    agents,
    publish,
    remind,
    timers,
    content,
    clock: (value: number) => {
      now = value;
    },
    tick: () => tick(),
  };
}
describe("R1 owned run liveness state", () => {
  it("fences history and foreign native ordinals and structured task advancement before recording proof", () => {
    const f = fixture();
    const ordinal: AgentStreamEvent = { ...f.content("native"), livenessProgressOrdinal: 1 };
    const task: AgentStreamEvent = {
      type: "timeline",
      provider: "codex",
      turnId: "turn",
      item: {
        type: "todo",
        items: [{ id: "task", text: "work", status: "completed", completed: true }],
      },
    };
    f.clock(1500);
    f.tracker.observe(f.agent, ordinal, true);
    f.tracker.observe(f.agent, { ...ordinal, turnId: "old", livenessProgressOrdinal: 900 });
    f.tracker.observe(f.agent, {
      ...ordinal,
      livenessEligible: false,
      livenessProgressOrdinal: 900,
    });
    f.tracker.observe(f.agent, task, true);
    f.tracker.observe(f.agent, { ...task, turnId: "old" });
    f.tracker.observe(f.agent, { ...task, livenessEligible: false });
    expect(f.agent.runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
    f.tracker.observe(f.agent, ordinal);
    expect(f.agent.runLiveness?.lastProgressAt).toBe(new Date(1500).toISOString());
    f.clock(2000);
    f.tracker.observe(f.agent, task);
    expect(f.agent.runLiveness?.lastProgressAt).toBe(new Date(2000).toISOString());
    f.clock(3000);
    f.tracker.observe(f.agent, ordinal);
    f.tracker.observe(f.agent, task);
    f.tick();
    expect(f.agent.runLiveness?.stalled).toBe(true);
    expect(f.remind).toHaveBeenCalledOnce();
    f.tracker.stop();
  });
  it("does not count history, foreign and provider-ineligible content or repeated fingerprints", () => {
    const f = fixture();
    f.clock(1500);
    f.tracker.observe(f.agent, f.content("history"), true);
    f.tracker.observe(f.agent, f.content("foreign", "old"));
    f.tracker.observe(f.agent, { ...f.content("ineligible"), livenessEligible: false });
    expect(f.agent.runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
    f.tracker.observe(f.agent, f.content("live"));
    f.clock(1800);
    f.tracker.observe(f.agent, f.content("live"));
    expect(f.agent.runLiveness?.lastProgressAt).toBe(new Date(1500).toISOString());
    f.tracker.stop();
  });
  it("keeps logical binding frozen and retires only the matching turn or owner", () => {
    const f = fixture();
    const runId = f.agent.runLiveness?.runId;
    f.tracker.bind(f.agent, "different");
    f.tracker.retire(f.agent, "different");
    expect(f.agent.runLiveness).toMatchObject({ runId, turnId: "turn" });
    const replacement = { ...f.agent, session: {} };
    f.agents.set(f.agent.id, replacement);
    f.clock(4000);
    f.tick();
    expect(f.remind).not.toHaveBeenCalled();
    expect(f.agent.runLiveness).toBeNull();
    f.tracker.stop();
  });
  it("publishes disabled state without treating config mutation as progress and uses one timer", () => {
    const f = fixture();
    f.clock(1500);
    f.tracker.configure({ enabled: true, inactivityMs: 2000, checkIntervalMs: 100 });
    expect(f.agent.runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
    f.publish.mockClear();
    f.tracker.configure({ enabled: false, inactivityMs: 2000, checkIntervalMs: 100 });
    expect(f.agent.runLiveness).toBeNull();
    expect(f.publish).toHaveBeenCalledWith(f.agent);
    expect(f.timers.clearInterval).toHaveBeenCalledTimes(2);
    f.tracker.stop();
  });
  it("bounds count and TTL, clears terminal/stop, and ignores invalid/backwards clocks", () => {
    const f = fixture();
    for (let i = 1; i <= RUN_LIVENESS_LIMIT; i++) {
      const agent = f.add(`agent-${i}`);
      f.tracker.begin(agent, agent.pendingForegroundTurn);
    }
    expect(f.agents.get(`agent-${RUN_LIVENESS_LIMIT}`)?.runLiveness).toBeUndefined();
    f.clock(NaN);
    f.tick();
    f.clock(-1);
    f.tick();
    expect(f.agent.runLiveness?.stalled).toBe(false);
    f.clock(1000 + RUN_LIVENESS_TTL_MS);
    f.tick();
    expect(f.agent.runLiveness).toBeNull();
    expect(f.remind).not.toHaveBeenCalled();
    const later = f.add("later");
    f.tracker.begin(later, later.pendingForegroundTurn);
    f.tracker.stop();
    expect(later.runLiveness).toBeNull();
    expect(f.timers.clearInterval).toHaveBeenCalledOnce();
  });
  it("rejects invalid thresholds, remains inactive when disabled, and cannot restart after stop", () => {
    const f = fixture(false);
    expect(f.agent.runLiveness).toBeUndefined();
    expect(f.timers.setInterval).not.toHaveBeenCalled();
    expect(() =>
      f.tracker.configure({ enabled: true, inactivityMs: 0, checkIntervalMs: 100 }),
    ).toThrow("positive integer");
    f.tracker.stop();
    expect(() =>
      f.tracker.configure({ enabled: true, inactivityMs: 1000, checkIntervalMs: 100 }),
    ).toThrow("stopped");
  });
});
describe("R1 wait since semantics", () => {
  it("resets on subtype/evidence change but preserves repeats and permission priority", () => {
    const tracker = new AgentWaitTracker();
    const agent = {
      lifecycle: "running",
      activeTurnId: "turn",
      pendingPermissions: new Map(),
      providerWait: { subtype: "capacity" as const, code: "serverOverloaded" },
    };
    expect(tracker.sync(agent, 1000)).toMatchObject({
      subtype: "capacity",
      since: new Date(1000).toISOString(),
    });
    expect(tracker.sync(agent, 2000)?.since).toBe(new Date(1000).toISOString());
    agent.providerWait.code = "flexUnavailable";
    expect(tracker.sync(agent, 3000)?.since).toBe(new Date(3000).toISOString());
    agent.pendingPermissions.set("question", {
      id: "question",
      provider: "codex",
      kind: "question",
      name: "Answer",
    });
    expect(tracker.sync(agent, 4000)).toMatchObject({ reason: "question" });
    expect(tracker.sync(agent, 4000)?.subtype).toBeUndefined();
    tracker.cancel(agent);
    expect(tracker.sync(agent, 5000)).toBeNull();
    agent.activeTurnId = "next";
    expect(tracker.sync(agent, 6000)?.reason).toBe("question");
  });
});
