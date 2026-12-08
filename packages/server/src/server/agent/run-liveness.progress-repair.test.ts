import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentStreamEvent } from "./agent-sdk-types.js";
import { CodexAppServerAgentSession } from "./providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./providers/codex/test-utils/fake-app-server.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { copyAgentStreamEvent } from "./stream-metadata.js";

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    expect(Date.now()).toBeLessThan(deadline);
    await flush();
  }
}

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "paseo-r1-progress-repair-"));
  let now = 1000;
  let tick!: () => void;
  const events: AgentStreamEvent[] = [];
  const reminders: unknown[] = [];
  const app = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: ["thread-1"] }),
    "turn/start": () => ({ turn: { id: "native-1" } }),
  });
  const logger = createTestLogger();
  const capabilities = {
    supportsStreaming: true,
    supportsSessionPersistence: false,
    supportsDynamicModes: false,
    supportsMcpServers: false,
    supportsReasoningStream: true,
    supportsToolInvocations: true,
  };
  const client: AgentClient = {
    provider: "codex",
    capabilities,
    isAvailable: async () => true,
    fetchCatalog: async () => ({ models: [], modes: [] }),
    createSession: async (config) => {
      const session = new CodexAppServerAgentSession(config, null, logger, async () => app.child);
      session.subscribe((event) => events.push(copyAgentStreamEvent(event)));
      return session;
    },
    resumeSession: async () => {
      throw new Error("No history session in this live fixture");
    },
  };
  const setInterval = vi.fn((callback: () => void) => {
    tick = callback;
    return 1;
  });
  const clearInterval = vi.fn();
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    paseoToolsEnabled: false,
    agentStreamCoalesceWindowMs: 100_000,
    runLiveness: {
      enabled: true,
      inactivityMs: 1000,
      checkIntervalMs: 100,
      now: () => now,
      timers: { setInterval, clearInterval },
    },
  });
  const unsubscribe = manager.subscribe(
    (event) => {
      if (event.type === "run_liveness_reminder") reminders.push(event);
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(
    { provider: "codex", cwd: directory, modeId: "auto", model: "gpt-5.4" },
    undefined,
    {},
  );
  const state = () => manager.getAgent(agent.id)!;
  const stream = manager.streamAgent(agent.id, "controlled local progress regression");
  const accepted = stream.next();
  await until(() => app.requests().some((request) => request.method === "turn/start"));
  await accepted;
  app.startsTurn({ threadId: "thread-1", turnId: "native-1" });
  await until(() => events.some((event) => event.type === "turn_started"));
  const notify = async (method: string, params: Record<string, unknown>) => {
    app.child.stdout.write(
      `${JSON.stringify({
        method,
        params: {
          threadId: "thread-1",
          turnId: "native-1",
          ...(method === "item/started" ? { startedAtMs: now } : {}),
          ...(method === "item/completed" ? { completedAtMs: now } : {}),
          ...params,
        },
      })}\n`,
    );
    for (let i = 0; i < 8; i++) await flush();
  };
  return {
    manager,
    state,
    events,
    reminders,
    notify,
    setInterval,
    clearInterval,
    clock: (value: number) => {
      now = value;
    },
    tick: () => tick(),
    close: async () => {
      await notify("turn/completed", {
        turn: { id: "native-1", status: "completed", items: [], error: null },
      });
      await until(() => state().runLiveness === null);
      await stream.return();
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      unsubscribe();
      app.assertNoErrors();
      rmSync(directory, { recursive: true, force: true });
      expect(setInterval).toHaveBeenCalledOnce();
      expect(clearInterval).toHaveBeenCalledOnce();
    },
  };
}

describe("R1 progress repair through actual Codex and public Manager", () => {
  it.each(["final_answer", null, undefined])(
    "hides assistant payload metadata for phase %s while owned copies retain native progress authority",
    async (phase) => {
      const f = await setup();
      const text = "Current substantive assistant answer.";
      const item = (value: string) => ({
        id: "assistant-visibility",
        type: "agentMessage",
        text: value,
        ...(phase !== undefined ? { phase } : {}),
      });
      const hidden = (event: AgentStreamEvent, eligible: boolean) => {
        expect(event).toMatchObject({
          type: "timeline",
          livenessEligible: eligible,
          item: { type: "assistant_message" },
        });
        expect(Object.getPrototypeOf(event)).toBe(Object.prototype);
        expect(Object.getOwnPropertyDescriptor(event, "livenessEligible")).toEqual({
          value: eligible,
          enumerable: false,
          writable: true,
          configurable: true,
        });
        const copy = copyAgentStreamEvent(event, { turnId: "owned-copy" });
        for (const key of ["livenessEligible", "livenessProgressOrdinal"]) {
          const descriptor = Object.getOwnPropertyDescriptor(event, key);
          expect(Object.getOwnPropertyDescriptor(copy, key)).toEqual(descriptor);
          if (descriptor) expect(descriptor.enumerable).toBe(false);
          expect(JSON.parse(JSON.stringify(event))).not.toHaveProperty(key);
          expect(JSON.parse(JSON.stringify(copy))).not.toHaveProperty(key);
        }
        return copy;
      };
      try {
        f.clock(1500);
        await f.notify("item/completed", {
          turnId: "old-native",
          completedAtMs: 1100,
          item: item("Foreign answer cannot consume current evidence."),
        });
        const foreign = hidden(f.events.at(-1)!, false);
        expect(foreign).not.toHaveProperty("livenessProgressOrdinal");
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
        await f.notify("item/started", { item: item("") });
        f.clock(1900);
        await f.notify("item/agentMessage/delta", { itemId: item("").id, delta: text });
        const current = hidden(f.events.at(-1)!, true);
        expect(current.livenessProgressOrdinal).toEqual(expect.any(Number));
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        f.clock(2200);
        await f.notify("item/agentMessage/delta", { itemId: item("").id, delta: text });
        expect(hidden(f.events.at(-1)!, true).livenessProgressOrdinal).toBe(
          current.livenessProgressOrdinal,
        );
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        const streamedEvents = f.events.length;
        await f.notify("item/completed", { item: item(text + text) });
        expect(f.events).toHaveLength(streamedEvents);
        expect(hidden(f.events.at(-1)!, true).livenessProgressOrdinal).toBe(
          current.livenessProgressOrdinal,
        );
        f.clock(2400);
        await f.notify("item/completed", { item: item(text + text) });
        expect(f.events).toHaveLength(streamedEvents);
        expect(hidden(f.events.at(-1)!, true).livenessProgressOrdinal).toBe(
          current.livenessProgressOrdinal,
        );
        await f.notify("item/completed", {
          turnId: "old-native",
          item: item("Late foreign suffix cannot advance the current run."),
        });
        hidden(f.events.at(-1)!, false);
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        f.tick();
        expect(f.state().runLiveness?.stalled).toBe(false);
        expect(f.reminders).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
  );

  it("hides reasoning payload metadata while owned copies retain native progress authority", async () => {
    const f = await setup();
    const delta = { itemId: "reasoning-visibility", delta: "Checking the owned source." };
    try {
      f.clock(1500);
      await f.notify("item/reasoning/textDelta", { ...delta, turnId: "old-native" });
      const foreign = f.events.at(-1)!;
      expect(foreign).toMatchObject({ type: "timeline", livenessEligible: false });
      expect(Object.getOwnPropertyDescriptor(foreign, "livenessEligible")).toMatchObject({
        value: false,
        enumerable: false,
      });
      expect(Object.getPrototypeOf(foreign)).toBe(Object.prototype);
      expect(JSON.parse(JSON.stringify(foreign))).not.toHaveProperty("livenessEligible");
      expect(copyAgentStreamEvent(foreign, { turnId: "owned-copy" }).livenessEligible).toBe(false);
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
      f.clock(1900);
      await f.notify("item/reasoning/textDelta", delta);
      const current = f.events.at(-1)!;
      expect(current).toMatchObject({
        type: "timeline",
        livenessEligible: true,
        livenessProgressOrdinal: expect.any(Number),
      });
      for (const key of ["livenessEligible", "livenessProgressOrdinal"]) {
        expect(Object.getOwnPropertyDescriptor(current, key)?.enumerable).toBe(false);
        expect(JSON.parse(JSON.stringify(current))).not.toHaveProperty(key);
        expect(Object.getOwnPropertyDescriptor(copyAgentStreamEvent(current), key)).toEqual(
          Object.getOwnPropertyDescriptor(current, key),
        );
      }
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      f.clock(2200);
      await f.notify("item/reasoning/textDelta", delta);
      await f.notify("item/reasoning/textDelta", {
        ...delta,
        turnId: "old-native",
        delta: "Foreign suffix cannot advance the current run.",
      });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
    } finally {
      await f.close();
    }
  });

  it("recognizes two distinct owned compactions without accepting original lifecycle replays", async () => {
    const f = await setup();
    const cycle = async (id: string, startedAtMs: number, completedAtMs: number) => {
      f.clock(startedAtMs);
      await f.notify("item/started", {
        startedAtMs,
        item: { id, type: "contextCompaction" },
      });
      f.clock(completedAtMs);
      await f.notify("item/completed", {
        completedAtMs,
        item: { id, type: "contextCompaction" },
      });
    };
    try {
      await cycle("compact-1", 1500, 1600);
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1600).toISOString());
      await cycle("compact-2", 2400, 2600);
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2600).toISOString());
      f.clock(3000);
      await f.notify("item/completed", {
        completedAtMs: 2600,
        item: { id: "compact-2", type: "contextCompaction" },
      });
      await f.notify("item/completed", {
        completedAtMs: 1600,
        item: { id: "compact-1", type: "contextCompaction" },
      });
      await f.notify("item/started", {
        startedAtMs: 1500,
        item: { id: "compact-1", type: "contextCompaction" },
      });
      await f.notify("item/completed", {
        completedAtMs: 1600,
        item: { id: "compact-1", type: "contextCompaction" },
      });
      await f.notify("item/completed", {
        turnId: "old-native",
        completedAtMs: 3000,
        item: { id: "compact-foreign", type: "contextCompaction" },
      });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2600).toISOString());
      f.tick();
      expect(f.state().runLiveness?.stalled).toBe(false);
      expect(f.reminders).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  it.each(["item/agentMessage/delta", "item/reasoning/textDelta"])(
    "does not let old native %s consume current same-item evidence",
    async (method) => {
      const f = await setup();
      const delta = { itemId: "shared-item", delta: "Current substantive text.", contentIndex: 0 };
      try {
        f.clock(1500);
        await f.notify(method, { ...delta, turnId: "old-native" });
        expect(f.events.at(-1)).toMatchObject({ type: "timeline", livenessEligible: false });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
        f.clock(1900);
        await f.notify(method, delta);
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        f.clock(2000);
        await f.notify(method, delta);
        await f.notify(method, { ...delta, turnId: "old-native", delta: "Foreign suffix." });
        await f.notify(method, delta);
        f.tick();
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        expect(f.state().runLiveness?.stalled).toBe(false);
        expect(f.reminders).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
  );

  it.each(["assistant", "reasoning"] as const)(
    "does not let old native %s completion consume current same-item progress or reset replay guards",
    async (kind) => {
      const f = await setup();
      const method = kind === "assistant" ? "item/agentMessage/delta" : "item/reasoning/textDelta";
      const text = "Current substantive text.";
      const item = (value: string) =>
        kind === "assistant"
          ? { id: "shared-item", type: "agentMessage", text: value, phase: null }
          : { id: "shared-item", type: "reasoning", summary: [], content: [value] };
      try {
        const runId = f.state().runLiveness?.runId;
        f.clock(1500);
        await f.notify("item/completed", {
          turnId: "old-native",
          completedAtMs: 1100,
          item: item("Old answer."),
        });
        expect(f.events.at(-1)).toMatchObject({
          type: "timeline",
          livenessEligible: false,
          item: {
            type: kind === "assistant" ? "assistant_message" : "reasoning",
            text: "Old answer.",
          },
        });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
        f.clock(1900);
        await f.notify(method, { itemId: "shared-item", delta: text, contentIndex: 0 });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        expect(f.events.at(-1)).toMatchObject({
          type: "timeline",
          turnId: f.state().runLiveness?.turnId,
          livenessEligible: true,
          item: { type: kind === "assistant" ? "assistant_message" : "reasoning", text },
        });
        f.clock(2000);
        f.tick();
        expect(f.state().runLiveness).toMatchObject({ runId, stalled: false });
        expect(f.reminders).toHaveLength(0);
        await f.notify("item/completed", { item: item(text) });
        f.clock(2400);
        await f.notify("item/completed", { item: item(text) });
        await f.notify(method, {
          itemId: "shared-item",
          delta: "Late replay suffix.",
          contentIndex: 0,
        });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        f.clock(2900);
        f.tick();
        expect(f.state().runLiveness).toMatchObject({ runId, stalled: true });
        expect(f.reminders).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
  );

  it.each(["assistant", "reasoning"] as const)(
    "isolates old native %s completion from already streamed current buffers",
    async (kind) => {
      const f = await setup();
      const method = kind === "assistant" ? "item/agentMessage/delta" : "item/reasoning/textDelta";
      try {
        f.clock(1400);
        await f.notify(method, {
          itemId: "shared-item",
          delta: "Current prefix.",
          contentIndex: 0,
        });
        f.clock(1500);
        await f.notify("item/completed", {
          turnId: "old-native",
          completedAtMs: 1100,
          item:
            kind === "assistant"
              ? { id: "shared-item", type: "agentMessage", text: "Old answer.", phase: null }
              : { id: "shared-item", type: "reasoning", summary: [], content: ["Old answer."] },
        });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1400).toISOString());
        f.clock(1900);
        await f.notify(method, {
          itemId: "shared-item",
          delta: "Current suffix.",
          contentIndex: 0,
        });
        expect(f.events.at(-1)).toMatchObject({
          type: "timeline",
          livenessEligible: true,
          item: {
            type: kind === "assistant" ? "assistant_message" : "reasoning",
            text: "Current suffix.",
          },
        });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        f.clock(2000);
        await f.notify(method, {
          itemId: "shared-item",
          delta: "Current suffix.",
          contentIndex: 0,
        });
        f.tick();
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
        expect(f.state().runLiveness?.stalled).toBe(false);
        expect(f.reminders).toHaveLength(0);
      } finally {
        await f.close();
      }
    },
  );

  it("isolates old STARTED phase and COMPLETED phase consumption from the current assistant", async () => {
    const f = await setup();
    try {
      f.clock(1500);
      await f.notify("item/started", {
        turnId: "old-native",
        item: { id: "shared-item", type: "agentMessage", text: "", phase: "commentary" },
      });
      f.clock(1900);
      await f.notify("item/agentMessage/delta", {
        itemId: "shared-item",
        delta: "Current assistant.",
      });
      expect(f.events.at(-1)).toMatchObject({
        livenessEligible: true,
        item: { type: "assistant_message", text: "Current assistant." },
      });
      await f.notify("item/started", {
        item: { id: "current-commentary", type: "agentMessage", text: "", phase: "commentary" },
      });
      await f.notify("item/completed", {
        turnId: "old-native",
        item: { id: "current-commentary", type: "agentMessage", text: "Old final.", phase: null },
      });
      f.clock(2100);
      await f.notify("item/agentMessage/delta", {
        itemId: "current-commentary",
        delta: "Current reasoning.",
      });
      expect(f.events.at(-1)).toMatchObject({
        livenessEligible: true,
        item: { type: "reasoning", text: "Current reasoning." },
      });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2100).toISOString());
      f.tick();
      expect(f.state().runLiveness?.stalled).toBe(false);
      expect(f.reminders).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  it("isolates old STARTED tool identity while preserving current start replay suppression", async () => {
    const f = await setup();
    const item = {
      id: "shared-tool",
      type: "mcpToolCall",
      status: "inProgress",
      server: "paseo",
      tool: "controlled_mock_tool",
      arguments: {},
      result: null,
      error: null,
    };
    try {
      f.clock(1500);
      await f.notify("item/started", { turnId: "old-native", item });
      expect(f.events.at(-1)).toMatchObject({
        livenessEligible: false,
        item: { type: "tool_call" },
      });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
      f.clock(1900);
      await f.notify("item/started", { item });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      f.clock(2000);
      await f.notify("item/started", { item });
      f.tick();
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      expect(f.state().runLiveness?.stalled).toBe(false);
      expect(f.reminders).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  it("recognizes substantive task 513 without pending entries exhausting evidence", async () => {
    const f = await setup();
    const plan = Array.from({ length: 513 }, (_, i) => ({
      step: `Task ${i}`,
      status: "pending",
    }));
    try {
      f.clock(1500);
      await f.notify("turn/plan/updated", { plan, explanation: null });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1000).toISOString());
      plan[512].status = "inProgress";
      f.clock(1900);
      await f.notify("turn/plan/updated", { plan, explanation: null });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      f.clock(2000);
      await f.notify("turn/plan/updated", { plan, explanation: null });
      plan[512].status = "pending";
      await f.notify("turn/plan/updated", { plan, explanation: null });
      plan[512].status = "inProgress";
      await f.notify("turn/plan/updated", { plan, explanation: null });
      f.tick();
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      expect(f.state().runLiveness?.stalled).toBe(false);
      expect(f.reminders).toHaveLength(0);
      f.clock(2400);
      plan[512].status = "completed";
      await f.notify("turn/plan/updated", { plan, explanation: null });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2400).toISOString());
    } finally {
      await f.close();
    }
  });

  it("recognizes distinct accepted commands sharing native lifecycle timestamps", async () => {
    const f = await setup();
    const command = async (id: string) => {
      const item = {
        id,
        type: "commandExecution",
        status: "inProgress",
        command: "true",
        cwd: tmpdir(),
        processId: null,
        commandActions: [],
        aggregatedOutput: null,
        exitCode: null,
        durationMs: null,
      };
      await f.notify("item/started", { startedAtMs: 1000, item });
      await f.notify("item/completed", {
        completedAtMs: 1100,
        item: { ...item, status: "completed", aggregatedOutput: "", exitCode: 0, durationMs: 100 },
      });
    };
    try {
      f.clock(1500);
      await command("command-1");
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1500).toISOString());
      f.clock(1900);
      await command("command-2");
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      f.clock(2500);
      await command("command-1");
      await command("command-2");
      f.tick();
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1900).toISOString());
      expect(f.state().runLiveness?.stalled).toBe(false);
      expect(f.reminders).toHaveLength(0);
    } finally {
      await f.close();
    }
  });

  it.each(["item/agentMessage/delta", "item/reasoning/textDelta"])(
    "continues owned content %s beyond 512, ignores native repeats, and clears stall only once",
    async (method) => {
      const f = await setup();
      try {
        for (let i = 0; i < 600; i++) {
          f.clock(2000 + i);
          await f.notify(method, {
            itemId: "long-message",
            delta: `unique-chunk-${i}. `,
          });
        }
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2599).toISOString());
        expect(f.events.at(-1)).toMatchObject({
          type: "timeline",
          livenessEligible: true,
          turnId: f.state().runLiveness?.turnId,
        });
        f.clock(3500);
        await f.notify(method, { itemId: "long-message", delta: "unique-chunk-0. " });
        await f.notify(method, {
          threadId: "foreign",
          itemId: "foreign-message",
          delta: "foreign progress",
        });
        await f.notify(method, {
          turnId: "old",
          itemId: "old-message",
          delta: "old progress",
        });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2599).toISOString());
        f.clock(3599);
        f.tick();
        expect(f.state().runLiveness?.stalled).toBe(true);
        expect(f.reminders).toHaveLength(1);
        f.clock(4000);
        await f.notify(method, {
          itemId: "long-message",
          delta: "genuinely-new-after-stall",
        });
        f.tick();
        expect(f.state().runLiveness).toMatchObject({
          lastProgressAt: new Date(4000).toISOString(),
          stalled: false,
        });
        for (let i = 0; i < 3; i++) {
          f.clock(4500 + i * 500);
          await f.notify(method, {
            itemId: "long-message",
            delta: "genuinely-new-after-stall",
          });
          f.tick();
        }
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(4000).toISOString());
        expect(f.state().runLiveness?.stalled).toBe(true);
        expect(f.reminders).toHaveLength(1);
        if (method === "item/agentMessage/delta") {
          const text =
            Array.from({ length: 600 }, (_, i) => `unique-chunk-${i}. `).join("") +
            "unique-chunk-0. " +
            "genuinely-new-after-stall".repeat(4);
          await f.notify("item/completed", {
            item: { id: "long-message", type: "agentMessage", text },
          });
          f.clock(6000);
          await f.notify("item/completed", {
            item: { id: "long-message", type: "agentMessage", text },
          });
          f.tick();
          expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(4000).toISOString());
          expect(f.reminders).toHaveLength(1);
        }
      } finally {
        await f.close();
      }
    },
  );

  it.each(["mcpToolCall", "commandExecution"] as const)(
    "continues validated native tool %s progress beyond 512 and rejects old completions",
    async (type) => {
      const f = await setup();
      const item = (id: string) =>
        type === "commandExecution"
          ? {
              id,
              type,
              status: "completed",
              command: "true",
              cwd: tmpdir(),
              aggregatedOutput: "controlled output",
              exitCode: 0,
              durationMs: 1,
            }
          : {
              id,
              type: "mcpToolCall",
              status: "completed",
              server: "paseo",
              tool: "controlled_mock_tool",
              arguments: {},
              result: { content: [] },
            };
      try {
        for (let i = 0; i < 600; i++) {
          f.clock(2000 + i);
          if (type === "commandExecution") {
            await f.notify("item/started", {
              item: { ...item(`tool-${i}`), status: "inProgress" },
            });
          }
          await f.notify("item/completed", { item: item(`tool-${i}`) });
        }
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2599).toISOString());
        f.clock(3500);
        await f.notify("item/completed", { item: item("tool-0"), completedAtMs: 2000 });
        await f.notify("item/completed", { turnId: "old", item: item("foreign-tool") });
        expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2599).toISOString());
        f.clock(3599);
        f.tick();
        expect(f.state().runLiveness?.stalled).toBe(true);
        expect(f.reminders).toHaveLength(1);
        f.clock(4000);
        if (type === "commandExecution") {
          await f.notify("item/started", { item: { ...item("tool-fresh"), status: "inProgress" } });
        }
        await f.notify("item/completed", { item: item("tool-fresh") });
        expect(f.state().runLiveness).toMatchObject({
          lastProgressAt: new Date(4000).toISOString(),
          stalled: false,
        });
        f.clock(5000);
        f.tick();
        expect(f.reminders).toHaveLength(1);
      } finally {
        await f.close();
      }
    },
  );

  it("counts owned task advancement and compaction, not identical or regressed task states", async () => {
    const f = await setup();
    const plan = (status: string) => ({ plan: [{ step: "Process data", status }] });
    try {
      f.clock(1500);
      await f.notify("turn/plan/updated", plan("inProgress"));
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1500).toISOString());
      f.clock(1800);
      await f.notify("turn/plan/updated", plan("inProgress"));
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(1500).toISOString());
      f.clock(2000);
      await f.notify("turn/plan/updated", plan("completed"));
      f.tick();
      expect(f.state().runLiveness).toMatchObject({
        lastProgressAt: new Date(2000).toISOString(),
        stalled: false,
      });
      expect(f.events.at(-1)).toMatchObject({
        type: "timeline",
        livenessEligible: true,
        item: { type: "todo", items: [{ status: "completed", completed: true }] },
      });
      f.clock(2500);
      await f.notify("turn/plan/updated", plan("inProgress"));
      await f.notify("turn/plan/updated", plan("completed"));
      await f.notify("turn/plan/updated", { ...plan("completed"), threadId: "foreign" });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2000).toISOString());
      f.clock(2800);
      await f.notify("item/started", { item: { id: "compact-1", type: "contextCompaction" } });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(2800).toISOString());
      f.clock(3000);
      await f.notify("item/completed", { item: { id: "compact-1", type: "contextCompaction" } });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(3000).toISOString());
      f.clock(3500);
      await f.notify("item/completed", { item: { id: "compact-1", type: "contextCompaction" } });
      expect(f.state().runLiveness?.lastProgressAt).toBe(new Date(3000).toISOString());
      expect(f.reminders).toHaveLength(0);
    } finally {
      await f.close();
    }
  });
});
