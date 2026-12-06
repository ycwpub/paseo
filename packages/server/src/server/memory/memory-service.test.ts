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

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function fixture(mode = "read-only") {
  const home = mkdtempSync(path.join(tmpdir(), "memory-service-audit-"));
  const logger = pino({ level: "silent" });
  const store = await PaseoMemoryStore.open({ paseoHome: home, logger });
  await store.update({
    settings: { ...(await store.getState()).settings, enabled: true, autoExtract: false },
  });
  const detail = await store.upsertExtractedMemory({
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
  let listener: (event: AgentManagerEvent) => void | Promise<void> = () => undefined;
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
  await service.start();
  let runToken = "";
  const compose = async (prompt: string, selectedAgent = agent) => {
    runToken = `run-${Math.random()}`;
    return service.compose(selectedAgent, prompt, { runToken });
  };
  cleanups.push(async () => {
    await service.stop();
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
    discard: async () => await service.discardTurn(agent.id, runToken, "failed"),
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
    const f = await fixture();
    await f.compose("Check project RPC");
    await f.start("turn");
    await f.read("turn");
    await f.read("turn");
    await f.finish("turn");
    expect(f.audits()).toEqual([
      expect.objectContaining({
        status: "details_read",
        turnId: "turn",
        assistantMessageId: "answer",
        memoryIds: [f.detail.id],
      }),
    ]);
    const reloaded = await PaseoMemoryStore.open({
      paseoHome: f.home,
      logger: pino({ level: "silent" }),
    });
    expect((await reloaded.getState()).details[0]?.useCount).toBe(1);
    expect((await reloaded.getState()).recentUsages?.[0]).toMatchObject({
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
      const f = await fixture(control === "off" ? "off" : "read-only");
      if (control === "conversation")
        await f.store.update({
          policyUpdates: [
            {
              target: { type: "conversation", id: "agent" },
              enabled: false,
              extractionInstructions: "",
            },
          ],
        });
      if (control === "master")
        await f.store.update({
          settings: { ...(await f.store.getState()).settings, enabled: false },
        });
      if (control === "scope")
        await f.store.update({
          scopePolicyUpdates: [
            {
              scope: { type: "project", id: "project" },
              enabled: false,
              extractionInstructions: "",
            },
          ],
        });
      await f.compose("Check project RPC");
      await f.start("turn");
      await f.read("turn");
      await f.finish("turn");
      expect(f.audits()[0]?.status).toBe(control === "scope" ? "not_observed" : "disabled");
      expect((await f.store.getState()).recentUsages).toEqual([]);
    },
  );

  test("duplicate and stale terminals cannot consume the next turn", async () => {
    const f = await fixture();
    await f.compose("first");
    await f.start("one");
    await f.read("one");
    await f.finish("one");
    await f.compose("second");
    await f.start("two");
    await f.finish("one");
    await f.read("one");
    await f.finish("unknown");
    await f.read("two");
    await f.finish("two");
    expect(f.audits().map((record) => record.turnId)).toEqual(["one", "two"]);
    expect((await f.store.getState()).details[0]?.useCount).toBe(2);
  });

  test.each(["turn_failed", "turn_canceled"] as const)(
    "keeps read evidence for %s without linking it to a successful answer",
    async (type) => {
      const f = await fixture();
      await f.compose("first");
      await f.start("one");
      await f.read("one");
      await f.emit({ type, provider: "codex", turnId: "one", reason: "canceled", error: "failed" });
      expect(f.audits()[0]).toMatchObject({
        outcome: type === "turn_failed" ? "failed" : "canceled",
        status: "details_read",
      });
      expect(f.audits()[0]?.assistantMessageId).toBeUndefined();
      expect((await f.store.getState()).recentUsages).toEqual([]);
      await f.compose("second");
      await f.start("two");
      await f.finish("two");
      expect(f.audits()[1]?.status).toBe("not_observed");
    },
  );

  test("ignores internal and memory-command turns and handles startup failure without an ID", async () => {
    const f = await fixture();
    await f.compose("internal", { ...f.agent, internal: true });
    await f.start("internal");
    await f.read("internal");
    await f.finish("internal");
    await f.compose("/memory on");
    await f.start("command");
    await f.finish("command");
    expect(f.audits()).toEqual([]);
    await f.compose("startup");
    await f.emit({ type: "turn_failed", provider: "codex", error: "Failed to start" });
    await f.discard();
    expect(f.audits()[0]?.outcome).toBe("failed");
  });

  test("expires unfinished audit state instead of carrying reads into later turns", async () => {
    const f = await fixture();
    const clock = vi.spyOn(Date, "now");
    try {
      clock.mockReturnValue(1000);
      await f.compose("first");
      await f.start("one");
      await f.read("one");
      clock.mockReturnValue(1000 + 25 * 60 * 60 * 1000);
      await f.finish("one");
      expect(f.audits()).toEqual([]);
      await f.compose("second");
      await f.start("two");
      await f.finish("two");
      expect(f.audits()[0]?.status).toBe("not_observed");
      expect((await f.store.getState()).recentUsages).toEqual([]);
    } finally {
      clock.mockRestore();
    }
  });

  test("does not treat unkeyed historical reads as current-turn evidence", async () => {
    const f = await fixture();
    await f.compose("current");
    await f.start("current");
    await f.emit({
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
    await f.finish("current");
    expect(f.audits()[0]?.memoryIds).toEqual([]);
    expect((await f.store.getState()).recentUsages).toEqual([]);
  });

  test("binds only the selected run token and discards abandoned startup state", async () => {
    const f = await fixture();
    await f.compose("abandoned");
    const abandonedToken = f.token();
    await f.compose("current");
    await f.start("current");
    await f.read("current");
    await f.finish("current");
    await f.service.discardTurn(f.agent.id, abandonedToken, "canceled");
    await f.service.discardTurn(f.agent.id, abandonedToken, "canceled");
    expect(f.audits()).toEqual([
      expect.objectContaining({
        outcome: "completed",
        turnId: "current",
        memoryIds: [f.detail.id],
      }),
      expect.objectContaining({ outcome: "canceled", memoryIds: [] }),
    ]);
    expect(f.audits()[1]?.turnId).toBeUndefined();
    expect((await f.store.getState()).details[0]?.useCount).toBe(1);
  });
});
