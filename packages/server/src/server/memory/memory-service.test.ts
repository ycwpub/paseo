import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { AgentManager, AgentManagerEvent, ManagedAgent } from "../agent/agent-manager.js";
import type { AgentStreamEvent, AgentTimelineItem } from "../agent/agent-sdk-types.js";
import type { MemoryReadAuditRecord } from "./memory-read-audit.js";
import { PaseoMemoryService } from "./memory-service.js";
import { PaseoMemoryStore } from "./memory-store.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function fixture(mode = "read-only") {
  const home = mkdtempSync(path.join(tmpdir(), "memory-service-audit-"));
  const logger = pino({ level: "silent" });
  const store = new PaseoMemoryStore({ paseoHome: home, logger });
  store.update({ settings: { ...store.getState().settings, enabled: true, autoExtract: false } });
  const detail = store.upsertExtractedMemory({
    title: "Project SOP",
    category: "procedure",
    content: "Check current RPC.",
    keywords: ["rpc"],
    confidence: 1,
    importance: 1,
    sourceAgentId: "source",
    origin: "explicit",
    scope: { type: "project", id: "project" },
  });
  const agent = {
    id: "agent",
    cwd: home,
    workspaceId: "workspace",
    provider: "codex",
    labels: { "paseo.memory-mode": mode },
    config: { provider: "codex", cwd: home },
    internal: false,
  } as ManagedAgent;
  let listener: (event: AgentManagerEvent) => void = () => undefined;
  const timeline: AgentTimelineItem[] = [
    { type: "user_message", text: "Check project RPC", messageId: "user" },
    { type: "assistant_message", text: "Checked", messageId: "answer" },
  ];
  const listProviders = vi.fn(async () => []);
  const onChanged = vi.fn();
  const manager = {
    setPromptContextComposer: () => undefined,
    setAgentAppendSystemPromptComposer: () => undefined,
    subscribe: (callback: typeof listener) => {
      listener = callback;
      return () => undefined;
    },
    getAgent: () => agent,
    getTimeline: () => timeline,
  } as unknown as AgentManager;
  const service = new PaseoMemoryService({
    paseoHome: home,
    store,
    logger,
    agentManager: manager,
    onChanged,
    providerSnapshotManager: { listProviders },
    readDaemonConfig: () => ({}),
    resolveProjectId: async () => "project",
  });
  service.start();
  let runToken = "";
  const compose = (prompt: string, selectedAgent = agent) => {
    runToken = `run-${Math.random()}`;
    return service.compose(selectedAgent, prompt, { runToken });
  };
  cleanups.push(() => {
    service.stop();
    rmSync(home, { recursive: true, force: true });
  });
  const emit = (event: AgentStreamEvent) =>
    listener({
      type: "agent_stream",
      agentId: agent.id,
      event,
    } as AgentManagerEvent);
  const start = (turnId: string) => {
    service.bindTurn(agent.id, runToken, turnId);
    emit({ type: "turn_started", provider: "codex", turnId });
  };
  const finish = (turnId: string) => emit({ type: "turn_completed", provider: "codex", turnId });
  const read = (turnId: string, filePath = detail.path, status = "completed") =>
    emit({
      type: "timeline",
      provider: "codex",
      turnId,
      item: {
        type: "tool_call",
        name: "Read",
        callId: `${turnId}:${filePath}`,
        status,
        error: status === "failed" ? "error" : null,
        detail: { type: "read", filePath, content: "Check current RPC." },
      },
    } as AgentStreamEvent);
  const auditsPath = path.join(home, "memory", "read-audits", "recent.json");
  const audits = (): MemoryReadAuditRecord[] =>
    existsSync(auditsPath) ? JSON.parse(readFileSync(auditsPath, "utf8")) : [];
  return {
    compose,
    token: () => runToken,
    discard: () => service.discardTurn(agent.id, runToken, "failed"),
    home,
    service,
    store,
    detail,
    agent,
    timeline,
    emit,
    start,
    finish,
    read,
    audits,
    listProviders,
    onChanged,
  };
}

describe("memory service read auditing", () => {
  test("records physical usage for read-only turns even when extraction is disabled", async () => {
    const f = fixture();
    await f.compose("Check project RPC");
    f.start("turn");
    f.read("turn");
    f.read("turn");
    f.finish("turn");
    expect(f.audits()).toEqual([
      expect.objectContaining({
        status: "details_read",
        turnId: "turn",
        assistantMessageId: "answer",
        memoryIds: [f.detail.id],
      }),
    ]);
    const reloaded = new PaseoMemoryStore({ paseoHome: f.home, logger: pino({ level: "silent" }) });
    expect(reloaded.getState().details[0]?.useCount).toBe(1);
    expect(reloaded.getState().recentUsages?.[0]).toMatchObject({
      agentId: "agent",
      turnId: "turn",
      assistantMessageId: "answer",
      memoryIds: [f.detail.id],
    });
    expect(f.listProviders).not.toHaveBeenCalled();
    expect(f.onChanged).toHaveBeenCalled();
  });

  test.each(["off", "conversation", "master", "scope"])(
    "audits disabled %s without recording out-of-scope usage",
    async (control) => {
      const f = fixture(control === "off" ? "off" : "read-only");
      if (control === "conversation")
        f.store.update({
          policyUpdates: [
            {
              target: { type: "conversation", id: "agent" },
              enabled: false,
              extractionInstructions: "",
            },
          ],
        });
      if (control === "master")
        f.store.update({
          settings: { ...f.store.getState().settings, enabled: false },
        });
      if (control === "scope")
        f.store.update({
          scopePolicyUpdates: [
            {
              scope: { type: "project", id: "project" },
              enabled: false,
              extractionInstructions: "",
            },
          ],
        });
      await f.compose("Check project RPC");
      f.start("turn");
      f.read("turn");
      f.finish("turn");
      expect(f.audits()[0]?.status).toBe(control === "scope" ? "not_observed" : "disabled");
      expect(f.store.getState().recentUsages).toEqual([]);
    },
  );

  test("duplicate and stale terminals cannot consume the next turn", async () => {
    const f = fixture();
    await f.compose("first");
    f.start("one");
    f.read("one");
    f.finish("one");
    await f.compose("second");
    f.start("two");
    f.finish("one");
    f.read("one");
    f.finish("unknown");
    f.read("two");
    f.finish("two");
    expect(f.audits().map((record) => record.turnId)).toEqual(["one", "two"]);
    expect(f.store.getState().details[0]?.useCount).toBe(2);
  });

  test.each(["turn_failed", "turn_canceled"] as const)(
    "keeps read evidence for %s without linking it to a successful answer",
    async (type) => {
      const f = fixture();
      await f.compose("first");
      f.start("one");
      f.read("one");
      f.emit({ type, provider: "codex", turnId: "one", reason: "canceled", error: "failed" });
      expect(f.audits()[0]).toMatchObject({
        outcome: type === "turn_failed" ? "failed" : "canceled",
        status: "details_read",
      });
      expect(f.audits()[0]?.assistantMessageId).toBeUndefined();
      expect(f.store.getState().recentUsages).toEqual([]);
      await f.compose("second");
      f.start("two");
      f.finish("two");
      expect(f.audits()[1]?.status).toBe("not_observed");
    },
  );

  test("ignores internal and memory-command turns and handles startup failure without an ID", async () => {
    const f = fixture();
    await f.compose("internal", { ...f.agent, internal: true });
    f.start("internal");
    f.read("internal");
    f.finish("internal");
    await f.compose("/memory on");
    f.start("command");
    f.finish("command");
    expect(f.audits()).toEqual([]);
    await f.compose("startup");
    f.emit({ type: "turn_failed", provider: "codex", error: "Failed to start" });
    f.discard();
    expect(f.audits()[0]?.outcome).toBe("failed");
  });

  test("expires unfinished audit state instead of carrying reads into later turns", async () => {
    const f = fixture();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(1000);
      await f.compose("first");
      f.start("one");
      f.read("one");
      clock.mockReturnValue(1000 + 25 * 60 * 60 * 1000);
      f.finish("one");
      expect(f.audits()).toEqual([]);
      await f.compose("second");
      f.start("two");
      f.finish("two");
      expect(f.audits()[0]?.status).toBe("not_observed");
      expect(f.store.getState().recentUsages).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  test("does not treat unkeyed historical reads as current-turn evidence", async () => {
    const f = fixture();
    await f.compose("current");
    f.start("current");
    f.emit({
      type: "timeline",
      provider: "codex",
      item: {
        type: "tool_call",
        name: "Read",
        callId: "history",
        status: "completed",
        error: null,
        detail: { type: "read", filePath: f.detail.path, content: "old result" },
      },
    });
    f.finish("current");
    expect(f.audits()[0]?.memoryIds).toEqual([]);
    expect(f.store.getState().recentUsages).toEqual([]);
  });

  test("binds only the selected run token and discards abandoned startup state", async () => {
    const f = fixture();
    await f.compose("abandoned");
    const abandonedToken = f.token();
    await f.compose("current");
    f.start("current");
    f.read("current");
    f.finish("current");
    f.service.discardTurn(f.agent.id, abandonedToken, "canceled");
    f.service.discardTurn(f.agent.id, abandonedToken, "canceled");
    expect(f.audits()).toEqual([
      expect.objectContaining({
        outcome: "completed",
        turnId: "current",
        memoryIds: [f.detail.id],
      }),
      expect.objectContaining({ outcome: "canceled", memoryIds: [] }),
    ]);
    expect(f.audits()[1]?.turnId).toBeUndefined();
    expect(f.store.getState().details[0]?.useCount).toBe(1);
  });
});
