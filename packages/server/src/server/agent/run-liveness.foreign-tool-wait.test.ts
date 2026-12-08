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

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    expect(Date.now()).toBeLessThan(deadline);
    await flush();
  }
}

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
const iso = (now: number) => new Date(now).toISOString();
const toolWait = (now: number) => ({
  reason: "tool",
  detail: "paseo.controlled_mock_tool",
  since: iso(now),
});
const providerWait = (now: number) => ({ reason: "provider", since: iso(now) });

async function setup() {
  const directory = mkdtempSync(join(tmpdir(), "paseo-r1-foreign-tool-wait-"));
  let now = 1000;
  let tick: (() => void) | undefined;
  const events: AgentStreamEvent[] = [];
  const presented: AgentStreamEvent[] = [];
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
      session.subscribe((event) => events.push(structuredClone(event)));
      return session;
    },
    resumeSession: async () => {
      throw new Error("No history in this live fixture");
    },
  };
  const setInterval = vi.fn((callback: () => void) => {
    tick = callback;
    return 1;
  });
  const clearInterval = vi.fn(() => {
    tick = undefined;
  });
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
      if (event.type === "agent_stream") presented.push(event.event);
      if (event.type === "run_liveness_reminder") reminders.push(event);
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(
    { provider: "codex", cwd: directory, model: "gpt-5.4", modeId: "auto" },
    undefined,
    {},
  );
  const state = () => manager.getAgent(agent.id)!;
  const stream = manager.streamAgent(agent.id, "controlled local wait ownership regression");
  await stream.next();
  const wire = (method: string, params: Record<string, unknown>, id?: number) => {
    console.log(JSON.stringify({ nativeInput: { method, params, ...(id ? { id } : {}) } }));
    app.child.stdout.write(`${JSON.stringify({ method, params, ...(id ? { id } : {}) })}\n`);
  };
  wire("turn/started", {
    threadId: "thread-1",
    turn: { id: "native-1", status: "inProgress", items: [], error: null },
  });
  await until(() => events.some((event) => event.type === "turn_started"));
  await flush();
  const owner = structuredClone(state().runLiveness!);
  expect(owner).toMatchObject({ runtimeGeneration: 1, turnId: "codex-turn-0" });
  expect(app.requests().filter((request) => request.method === "turn/start")).toHaveLength(1);
  let barrier = 0;
  const notify = async (method: string, params: Record<string, unknown>, replay: boolean) => {
    const count = events.length;
    wire(method, { threadId: "thread-1", turnId: "native-1", ...params });
    if (replay) {
      const marker = `Replay delivery barrier ${++barrier}`;
      wire("error", {
        threadId: "thread-1",
        turnId: "native-1",
        willRetry: true,
        error: { message: marker, codexErrorInfo: "other", additionalDetails: null },
      });
      await until(() =>
        events
          .slice(count)
          .some(
            (event) =>
              event.type === "timeline" &&
              event.item.type === "error" &&
              event.item.message.includes(marker),
          ),
      );
    } else {
      await until(() => events.length > count);
    }
    await flush();
  };
  const lifecycle = async (
    status: "running" | "completed",
    at: number,
    turnId = "native-1",
    nativeAt = at,
    replay = false,
  ) => {
    now = at;
    await notify(
      status === "running" ? "item/started" : "item/completed",
      {
        turnId,
        ...(status === "running" ? { startedAtMs: nativeAt } : { completedAtMs: nativeAt }),
        item:
          status === "running" ? item : { ...item, status: "completed", result: { content: [] } },
      },
      replay,
    );
    console.log(
      JSON.stringify({
        checkpoint: { at, turnId, status, wait: state().waitState, liveness: state().runLiveness },
      }),
    );
  };
  const assertOwner = (progress: number) => {
    expect(state().runLiveness).toEqual({ ...owner, lastProgressAt: iso(progress) });
  };
  return {
    manager,
    state,
    events,
    presented,
    reminders,
    wire,
    lifecycle,
    assertOwner,
    clock: (value: number) => (now = value),
    tick: () => tick!(),
    close: async () => {
      wire("turn/completed", {
        threadId: "thread-1",
        turn: { id: "native-1", status: "completed", items: [], error: null },
      });
      await until(() => state().runLiveness === null);
      expect(state().waitState).toBeNull();
      await stream.return();
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      unsubscribe();
      app.assertNoErrors();
      rmSync(directory, { recursive: true, force: true });
      expect(setInterval).toHaveBeenCalledOnce();
      expect(clearInterval).toHaveBeenCalledOnce();
      expect(tick).toBeUndefined();
      console.log(
        JSON.stringify({
          cleanup: true,
          timersCreated: 1,
          timersCleared: 1,
          nativeChildren: 0,
          realSends: 0,
        }),
      );
    },
  };
}

describe("R1 foreign tool wait through actual Codex and public Manager", () => {
  it("rejects foreign starts before coalescing and keeps the current wait through matching completion and duplicates", async () => {
    const f = await setup();
    try {
      expect(f.state().waitState).toEqual(providerWait(1000));
      await f.lifecycle("running", 1500, "old-native", 1100);
      expect(f.events.at(-1)).toMatchObject({
        livenessEligible: false,
        item: { type: "tool_call" },
      });
      expect(f.events.at(-1)).not.toHaveProperty("turnId");
      expect(f.state().waitState).toEqual(providerWait(1000));
      f.assertOwner(1000);
      expect(f.presented.at(-1)).toMatchObject({
        turnId: "codex-turn-0",
        item: { type: "tool_call", status: "running" },
      });
      const presentedCount = f.presented.length;
      await f.lifecycle("running", 1900);
      expect(f.state().waitState).toEqual(toolWait(1900));
      f.assertOwner(1900);
      expect(f.presented).toHaveLength(presentedCount);
      await f.lifecycle("running", 2000, "native-1", 1900, true);
      expect(f.state().waitState).toEqual(toolWait(1900));
      f.assertOwner(1900);
      await f.lifecycle("completed", 2100, "old-native", 1100);
      expect(f.state().waitState).toEqual(toolWait(1900));
      f.assertOwner(1900);
      await f.lifecycle("completed", 2400);
      expect(f.state().waitState).toEqual(providerWait(2400));
      f.assertOwner(2400);
      await f.lifecycle("completed", 2800, "native-1", 2400, true);
      expect(f.state().waitState).toEqual(providerWait(2400));
      f.assertOwner(2400);
      f.clock(3400);
      f.tick();
      expect(f.state().runLiveness?.stalled).toBe(true);
      expect(f.reminders).toHaveLength(1);
      f.tick();
      expect(f.reminders).toHaveLength(1);
    } finally {
      await f.close();
    }
  });

  it("does not let foreign completion consume an already owned same-ID tool wait", async () => {
    const f = await setup();
    try {
      await f.lifecycle("running", 1900);
      expect(f.state().waitState).toEqual(toolWait(1900));
      await f.lifecycle("completed", 2100, "old-native", 1100);
      expect(f.events.at(-1)).toMatchObject({
        livenessEligible: false,
        item: { status: "completed" },
      });
      expect(f.state().waitState).toEqual(toolWait(1900));
      f.assertOwner(1900);
      await f.lifecycle("completed", 2400);
      expect(f.state().waitState).toEqual(providerWait(2400));
      f.assertOwner(2400);
    } finally {
      await f.close();
    }
  });

  it.each(["permission", "question"] as const)(
    "keeps %s priority without losing the underlying current tool to foreign completion",
    async (kind) => {
      const f = await setup();
      try {
        await f.lifecycle("running", 1900);
        f.clock(2000);
        const method =
          kind === "permission"
            ? "item/commandExecution/requestApproval"
            : "item/tool/requestUserInput";
        f.wire(
          method,
          {
            threadId: "thread-1",
            turnId: "native-1",
            itemId: "approval",
            ...(kind === "permission"
              ? { startedAtMs: 2000, command: "true", cwd: tmpdir(), reason: "Mock approval" }
              : {
                  isBlocking: true,
                  questions: [
                    { id: "choice", header: "Choice", question: "Choose?", options: null },
                  ],
                }),
          },
          900,
        );
        await until(() => f.state().pendingPermissions.size === 1);
        const request = f.state().pendingPermissions.values().next().value!;
        expect(f.state().waitState).toEqual({
          reason: kind,
          detail: request.title || request.name,
          since: iso(2000),
        });
        const priority = f.state().waitState;
        await f.lifecycle("completed", 2100, "old-native", 1100);
        expect(f.state().waitState).toBe(priority);
        f.assertOwner(kind === "question" ? 2000 : 1900);
        f.clock(2200);
        f.tick();
        expect(f.reminders).toHaveLength(0);
        await f.manager.respondToPermission(f.state().id, request.id, {
          behavior: "deny",
          message: "Mock-only cleanup",
        });
        await until(() => f.state().pendingPermissions.size === 0);
        expect(f.state().waitState).toEqual(toolWait(2200));
        await f.lifecycle("completed", 2400);
        expect(f.state().waitState).toEqual(providerWait(2400));
      } finally {
        await f.close();
      }
    },
  );
});
