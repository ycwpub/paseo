import { describe, expect, it } from "vitest";
import type { AgentStreamEvent } from "./agent-sdk-types.js";
import { NativeProgressClock, RunProgress, RUN_PROGRESS_ENTRY_LIMIT } from "./run-progress.js";

type TimelineEvent = Extract<AgentStreamEvent, { type: "timeline" }>;
const content = (text: string): TimelineEvent => ({
  type: "timeline",
  provider: "codex",
  turnId: "turn",
  item: { type: "assistant_message", text },
});
const todo = (id: string, status: "pending" | "in_progress" | "completed"): TimelineEvent => ({
  type: "timeline",
  provider: "codex",
  turnId: "turn",
  item: {
    type: "todo",
    items: [{ id, text: `task-${id}`, status, completed: status === "completed" }],
  },
});

describe("R1 bounded run progression evidence", () => {
  it("uses native lifecycle high water after item eviction and separates accepted native turns", () => {
    const progress = new RunProgress();
    const native = new NativeProgressClock();
    const tool: TimelineEvent = {
      type: "timeline",
      provider: "codex",
      turnId: "turn",
      item: {
        type: "tool_call",
        callId: "call",
        name: "tool",
        status: "completed",
        error: null,
        detail: { type: "unknown", input: null, output: null },
      },
    };
    const first = native.tag(tool, true, { turnId: "native-1", atMs: 1000 });
    expect(progress.observe(first)).toBe(true);
    for (let i = 1; i < 1000; i++) {
      expect(progress.observe(native.tag(tool, true, { turnId: "native-1", atMs: 1000 + i }))).toBe(
        true,
      );
    }
    expect(progress.observe(native.tag(tool, true, { turnId: "native-1", atMs: 1000 }))).toBe(
      false,
    );
    expect(progress.observe(native.tag(tool, true, { turnId: "native-1", atMs: NaN }))).toBe(false);
    expect(progress.observe(first)).toBe(false);
    expect(progress.observe(native.tag(tool, true, { turnId: "native-2", atMs: 1000 }))).toBe(true);
  });
  it("keeps recognizing proven native advancement after fallback saturation without FIFO replay", () => {
    const progress = new RunProgress();
    for (let i = 0; i < RUN_PROGRESS_ENTRY_LIMIT; i++) {
      expect(progress.observe(content(`fallback-${i}`))).toBe(true);
    }
    expect(progress.observe(content("fallback-new-without-proof"))).toBe(false);
    const native = new NativeProgressClock();
    const first = native.tag(content("native-0"), true);
    expect(progress.observe(first)).toBe(true);
    for (let i = 1; i < 1000; i++) {
      expect(progress.observe(native.tag(content(`native-${i}`), true))).toBe(true);
    }
    expect(progress.observe(first)).toBe(false);
    expect(progress.observe(native.tag(content("native-0"), false))).toBe(false);
    expect(progress.observe(content("fallback-0"))).toBe(false);
  });

  it("requires positive safe native ordinals and substantive content rather than metadata", () => {
    const progress = new RunProgress();
    for (const livenessProgressOrdinal of [
      NaN,
      Infinity,
      -1,
      0,
      1.5,
      Number.MAX_SAFE_INTEGER + 1,
    ]) {
      expect(progress.observe({ ...content("invalid"), livenessProgressOrdinal })).toBe(false);
    }
    expect(progress.observe({ ...content(" "), livenessProgressOrdinal: 1 })).toBe(false);
    expect(
      progress.observe({
        ...content("ignored"),
        item: { type: "error", message: "retry" },
        livenessProgressOrdinal: 1,
      }),
    ).toBe(false);
    expect(progress.observe({ ...content("valid"), livenessProgressOrdinal: 1 })).toBe(true);
    expect(
      progress.observe({ ...content("different text, same proof"), livenessProgressOrdinal: 1 }),
    ).toBe(false);
  });

  it("does not allocate substantive evidence to pending-only tasks", () => {
    const progress = new RunProgress();
    for (let i = 0; i < RUN_PROGRESS_ENTRY_LIMIT; i++) {
      expect(progress.observe(todo(String(i), "pending"))).toBe(false);
    }
    for (let i = 0; i < RUN_PROGRESS_ENTRY_LIMIT; i++) {
      expect(progress.observe(todo(String(i), "in_progress"))).toBe(true);
      expect(progress.observe(todo(String(i), "completed"))).toBe(true);
      expect(progress.observe(todo(String(i), "pending"))).toBe(false);
      expect(progress.observe(todo(String(i), "completed"))).toBe(false);
    }
    expect(
      progress.observe({
        ...todo("0", "completed"),
        item: {
          type: "todo",
          items: [{ id: "0", text: "task-0", status: "completed", completed: false }],
        },
      }),
    ).toBe(false);
  });

  it("recognizes full-plan advancement beyond 512 substantive identities without replay refresh", () => {
    const progress = new RunProgress();
    const items = Array.from({ length: 600 }, (_, i) => ({
      id: String(i),
      text: `Task ${i}`,
      status: "pending" as "pending" | "in_progress" | "completed",
      completed: false,
    }));
    const event = (): TimelineEvent => ({
      type: "timeline",
      provider: "codex",
      turnId: "turn",
      item: { type: "todo", items },
    });
    expect(progress.observe(event())).toBe(false);
    for (const item of items) {
      item.status = "in_progress";
      expect(progress.observe(event())).toBe(true);
      item.status = "completed";
      item.completed = true;
      expect(progress.observe(event())).toBe(true);
      expect(progress.observe(event())).toBe(false);
    }
    items[599].status = "in_progress";
    items[599].completed = false;
    expect(progress.observe(event())).toBe(false);
    items[599].status = "completed";
    expect(progress.observe(event())).toBe(false);
    items[599].completed = true;
    expect(progress.observe(event())).toBe(false);
  });

  it("separates accepted command lifecycle identities at equal timestamps and rejects orphan replay", () => {
    const native = new NativeProgressClock();
    const progress = new RunProgress();
    const tool = (id: string, status: "running" | "completed"): TimelineEvent => ({
      type: "timeline",
      provider: "codex",
      turnId: "turn",
      item: {
        type: "tool_call",
        callId: id,
        name: "command",
        status,
        error: null,
        detail: { type: "unknown", input: null, output: null },
      },
    });
    const firstLifecycle = {};
    for (let i = 0; i < 600; i++) {
      const lifecycle = i === 0 ? firstLifecycle : {};
      const start = { turnId: "native", atMs: 1000, lifecycle };
      const complete = { ...start, atMs: 1100 };
      expect(progress.observe(native.tag(tool(String(i), "running"), true, start))).toBe(true);
      expect(progress.observe(native.tag(tool(String(i), "completed"), true, complete))).toBe(true);
      expect(progress.observe(native.tag(tool(String(i), "completed"), true, complete))).toBe(
        false,
      );
    }
    expect(
      progress.observe(
        native.tag(tool("0", "completed"), true, {
          turnId: "native",
          atMs: 1100,
          lifecycle: firstLifecycle,
        }),
      ),
    ).toBe(false);
    expect(
      progress.observe(
        native.tag(tool("0", "completed"), true, {
          turnId: "native",
          atMs: 1100,
          lifecycle: {},
        }),
      ),
    ).toBe(false);
  });
});
