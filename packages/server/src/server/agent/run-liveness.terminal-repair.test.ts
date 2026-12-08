import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as flush } from "node:timers/promises";
import { describe, expect, it, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentStreamEvent } from "./agent-sdk-types.js";
import type { AgentTurnChangesSnapshot } from "@getpaseo/protocol/agent-types";
import { CodexAppServerAgentSession } from "./providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./providers/codex/test-utils/fake-app-server.js";
import { LarkConversationTransport } from "../channels/lark/lark-conversation-transport.js";
import { createTestLogger } from "../../test-utils/test-logger.js";

async function until(check: () => boolean) {
  const deadline = Date.now() + 5000;
  while (!check()) {
    expect(Date.now()).toBeLessThan(deadline);
    await flush();
  }
}

const isTimelineError = (event: AgentStreamEvent) =>
  event.type === "timeline" && event.item.type === "error";

async function setup(history?: AgentStreamEvent[]) {
  const directory = mkdtempSync(join(tmpdir(), "paseo-r1-terminal-repair-"));
  const logger = createTestLogger();
  let now = 1000;
  let tick: (() => void) | undefined;
  let turn = 0;
  let captureEntered = false;
  let release!: (changes: AgentTurnChangesSnapshot) => void;
  const capture = new Promise<AgentTurnChangesSnapshot>((resolve) => (release = resolve));
  const events: AgentStreamEvent[] = [];
  const presented: AgentStreamEvent[] = [];
  const publishedLiveness: unknown[] = [];
  const reminders: unknown[] = [];
  const deliveries: Promise<void>[] = [];
  const app = createFakeCodexAppServer({
    "thread/loaded/list": () => ({ data: ["thread-1"] }),
    "turn/start": () => ({ turn: { id: `native-${++turn}` } }),
    "turn/interrupt": () => ({}),
  });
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
      if (history) {
        session.streamHistory = async function* () {
          for (const event of history) {
            console.log(JSON.stringify({ publicHistoryInput: event }));
            yield event;
          }
        };
      }
      return session;
    },
    resumeSession: async () => {
      throw new Error("No resumed session in this public fixture");
    },
  };
  const setInterval = vi.fn((callback: () => void) => {
    tick = callback;
    return 1;
  });
  const clearInterval = vi.fn(() => (tick = undefined));
  const manager = new AgentManager({
    clients: { codex: client },
    logger,
    paseoToolsEnabled: false,
    agentStreamCoalesceWindowMs: 0,
    turnGitChangeCapture: {
      captureBaseline: async () => ({ repositories: [] }),
      captureChanges: async () => {
        captureEntered = true;
        return capture;
      },
    },
    runLiveness: {
      enabled: true,
      inactivityMs: 1000,
      checkIntervalMs: 100,
      now: () => now,
      timers: { setInterval, clearInterval },
    },
  });
  const agent = await manager.createAgent(
    { provider: "codex", cwd: directory, model: "gpt-5.4", modeId: "auto" },
    undefined,
    {},
  );
  const binding = {
    botId: "bot",
    appId: "app",
    agentId: agent.id,
    chatId: "mock-chat",
    userOpenId: "mock-user",
    sourceMessageId: "mock-root",
    config: { appId: "app", appSecret: "fake", domain: "feishu" as const, enabled: true },
  };
  const sendMessage = vi.fn(async () => ({ messageId: "mock-sent", threadId: null }));
  const transport = new LarkConversationTransport({
    agentManager: manager,
    logger,
    receiptsPath: join(directory, "receipts.json"),
    resolveBindings: (id) => (id === agent.id ? [binding] : []),
    adapter: { startEvents: async () => ({ close: () => {} }), sendMessage },
    subscribeAgentEvents: false,
  });
  const detach = manager.subscribe(
    (event) => {
      if (event.type === "agent_stream") presented.push(event.event);
      if (event.type === "agent_state") publishedLiveness.push(event.agent.runLiveness);
      if (event.type === "run_liveness_reminder") {
        reminders.push(event.reminder);
        deliveries.push(transport.handleAgentEvent(event));
      }
    },
    { replayState: false },
  );
  const wire = (method: string, params: Record<string, unknown>) => {
    console.log(JSON.stringify({ nativeInput: { method, params } }));
    app.child.stdout.write(`${JSON.stringify({ method, params })}\n`);
  };
  const state = () => manager.getAgent(agent.id)!;
  const streams: AsyncGenerator<AgentStreamEvent>[] = [];
  const start = async () => {
    const stream = manager.streamAgent(agent.id, "Public terminal liveness regression");
    streams.push(stream);
    await stream.next();
    const count = events.length;
    wire("turn/started", {
      threadId: "thread-1",
      turn: { id: `native-${turn}`, status: "inProgress", items: [], error: null },
    });
    await until(() => events.slice(count).some((event) => event.type === "turn_started"));
    await flush();
    return stream;
  };
  const terminal = (status: "completed" | "failed" | "interrupted", native = `native-${turn}`) =>
    wire("turn/completed", {
      threadId: "thread-1",
      turn: {
        id: native,
        status,
        items: [],
        error: status === "failed" ? { message: "Controlled failure" } : null,
      },
    });
  return {
    manager,
    agent,
    state,
    start,
    terminal,
    wire,
    events,
    presented,
    publishedLiveness,
    reminders,
    sendMessage,
    release,
    captureEntered: () => captureEntered,
    clock: (value: number) => (now = value),
    tick: async () => {
      tick!();
      await Promise.all(deliveries);
    },
    close: async () => {
      release({ repositories: [] });
      manager.prepareForShutdown();
      await manager.closeAgent(agent.id);
      await Promise.all(streams.map((stream) => stream.return()));
      await Promise.allSettled(deliveries);
      await transport.close();
      detach();
      await manager.flushForShutdown();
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

describe("R1 public Manager terminal liveness", () => {
  it("retires and publishes the completed run before deferred Git capture without settling its turn early", async () => {
    const f = await setup();
    try {
      const stream = await f.start();
      const owner = f.state().runLiveness!;
      expect(owner.turnId).toBe("codex-turn-0");
      f.publishedLiveness.length = 0;
      f.clock(1500);
      f.terminal("completed");
      await until(f.captureEntered);
      expect(f.events.at(-1)).toMatchObject({ type: "turn_completed", turnId: owner.turnId });
      f.clock(2500);
      await f.tick();
      expect(f.sendMessage).not.toHaveBeenCalled();
      expect(f.state().runLiveness).toBeNull();
      expect(f.publishedLiveness).toContain(null);
      expect(f.state()).toMatchObject({
        lifecycle: "running",
        activeTurnId: owner.turnId,
        activeForegroundTurnId: owner.turnId,
      });
      expect(f.presented.some((event) => event.type === "turn_completed")).toBe(false);
      f.clock(3500);
      await f.tick();
      expect(f.reminders).toHaveLength(0);
      expect(f.sendMessage).not.toHaveBeenCalled();
      const changes = {
        repositories: [
          {
            cwd: f.agent.cwd,
            files: [
              { path: "owned.txt", isNew: true, isDeleted: false, additions: 1, deletions: 0 },
            ],
          },
        ],
      };
      f.release(changes);
      const terminal = await stream.next();
      expect(terminal.value).toMatchObject({ type: "turn_completed" });
      await until(() => f.state().activeTurnId === null);
      expect(f.presented.at(-1)).toMatchObject({ type: "turn_completed", turnChanges: changes });
      expect(f.state().waitState).toBeNull();
      expect(f.state().runLiveness).toBeNull();
      await stream.return();
    } finally {
      await f.close();
    }
  });

  it.each(["failed", "interrupted"] as const)(
    "retires an owned native %s terminal",
    async (status) => {
      const f = await setup();
      try {
        const stream = await f.start();
        f.clock(1500);
        f.terminal(status);
        await until(() => f.state().activeTurnId === null);
        expect(f.state().runLiveness).toBeNull();
        expect(f.state().waitState).toBeNull();
        expect(f.captureEntered()).toBe(false);
        f.clock(2500);
        await f.tick();
        expect(f.reminders).toHaveLength(0);
        expect(f.sendMessage).not.toHaveBeenCalled();
        await stream.return();
      } finally {
        await f.close();
      }
    },
  );

  it("keeps the successor owner through historical and stale native terminals", async () => {
    const history: AgentStreamEvent[] = [];
    const f = await setup(history);
    try {
      const first = await f.start();
      f.terminal("completed");
      await until(f.captureEntered);
      f.release({ repositories: [] });
      await until(() => f.state().activeTurnId === null);
      await first.return();
      f.clock(2000);
      const next = await f.start();
      const owner = structuredClone(f.state().runLiveness);
      expect(owner).toMatchObject({ turnId: "codex-turn-1" });
      history.push(
        { type: "turn_completed", provider: "codex", turnId: "codex-turn-1" },
        {
          type: "timeline",
          provider: "codex",
          turnId: "old-history",
          item: { type: "assistant_message", text: "Historical reply" },
        },
      );
      await f.manager.hydrateTimelineFromProvider(f.agent.id, { force: true });
      expect(f.manager.getTimeline(f.agent.id)).toContainEqual(
        expect.objectContaining({ type: "assistant_message", text: "Historical reply" }),
      );
      expect(f.state().runLiveness).toEqual(owner);
      f.terminal("completed", "native-1");
      f.terminal("failed", "foreign-native");
      const count = f.events.length;
      f.wire("error", {
        threadId: "thread-1",
        turnId: "native-2",
        willRetry: true,
        error: {
          message: "Stale terminal delivery barrier",
          codexErrorInfo: "other",
          additionalDetails: null,
        },
      });
      await until(() => f.events.slice(count).some(isTimelineError));
      await flush();
      expect(f.state().runLiveness).toEqual(owner);
      expect(f.state().activeTurnId).toBe("codex-turn-1");
      f.clock(3000);
      await f.tick();
      expect(f.reminders).toHaveLength(1);
      expect(f.sendMessage).toHaveBeenCalledOnce();
      f.terminal("completed");
      await until(() => f.state().activeTurnId === null);
      await next.return();
      expect(f.state().runLiveness).toBeNull();
    } finally {
      await f.close();
    }
  });
});
