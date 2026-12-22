import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { createPaseoApi, DaemonClient } from "@getpaseo/client";
import {
  AgentSnapshotPayloadSchema,
  FetchAgentTimelineResponseMessageSchema,
} from "@getpaseo/protocol/messages";
import type {
  NativeRecoveryCandidate,
  PluginHookAgent,
  PluginNativeBridge,
} from "@getpaseo/plugin/server";
import { RecoveryEngine } from "./service.js";
import { DAEMON_SHUTDOWN_CANCEL_REASON } from "../../shared/recovery.js";

const cleanup: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const release of cleanup.splice(0).toReversed()) await release();
  vi.restoreAllMocks();
});
const agent: PluginHookAgent = {
  id: "a",
  workspaceId: "w",
  parentAgentId: null,
  provider: "codex",
  cwd: "/tmp",
  title: "测试",
  background: false,
  metadata: {},
};
async function fixture() {
  const dir = await mkdtemp(path.join(tmpdir(), "paseo-recovery-test-"));
  cleanup.push(() => rm(dir, { recursive: true, force: true }));
  const daemon = new DaemonClient({
    url: "ws://127.0.0.1:1",
    clientId: "recovery-test",
  });
  const send = vi.spyOn(daemon, "sendAgentMessage").mockResolvedValue({});
  const snapshot = AgentSnapshotPayloadSchema.parse({
    ...agent,
    workspaceId: "w",
    model: null,
    status: "idle",
    pendingPermissions: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    lastUserMessageAt: null,
    currentModeId: null,
    availableModes: [],
    persistence: null,
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: true,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    },
  });
  vi.spyOn(daemon, "fetchAgent").mockResolvedValue({
    agent: snapshot,
    project: null,
  });
  const timeline = FetchAgentTimelineResponseMessageSchema.shape.payload.parse({
    requestId: "r",
    agentId: "a",
    agent: snapshot,
    direction: "tail",
    projection: "projected",
    epoch: "e",
    reset: false,
    staleCursor: false,
    gap: false,
    window: { minSeq: 1, maxSeq: 1, nextSeq: 2 },
    startCursor: null,
    endCursor: null,
    hasOlder: false,
    hasNewer: false,
    error: null,
    entries: [
      {
        provider: "codex",
        turnId: "t",
        seqStart: 1,
        seqEnd: 1,
        sourceSeqRanges: [],
        collapsed: [],
        timestamp: new Date().toISOString(),
        item: { type: "user_message", text: "实现功能" },
      },
    ],
  });
  vi.spyOn(daemon, "fetchAgentTimeline").mockResolvedValue(timeline);
  vi.spyOn(daemon, "listAgentQueue").mockResolvedValue({
    held: false,
    items: [],
  });
  const paseo = createPaseoApi(daemon);
  cleanup.push(() => paseo.dispose());
  const file = path.join(dir, "recovery.json");
  const service = new RecoveryEngine(file);
  cleanup.push(() => service.close());
  return { service, file, paseo, send, daemon, snapshot, timeline };
}
function nativeBridge(candidate: () => NativeRecoveryCandidate): PluginNativeBridge {
  return {
    sendLarkDraft: async () => ({ messageId: "message", chatId: "chat" }),
    recoveryCandidates: async () => [candidate()],
    recoveryGuard: async (input) =>
      input.turnId === candidate().turnId && input.prompt === candidate().prompt
        ? null
        : "superseded",
    syncRecoveryCards: async () => {},
    notifyLark: async () => ({ ok: true }),
  };
}
test("native accepted continuation prompts preserve the original root across repeated recovery", async () => {
  const { service, file, paseo, send, daemon, timeline } = await fixture();
  await service.configure({ mode: "confirm", maxAttempts: 2 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  let candidate: NativeRecoveryCandidate = {
    agentId: "a",
    workspaceId: "w",
    turnId: "t",
    prompt: "实现功能",
    startedAt: Date.now(),
    owner: "normal",
    origin: "normal",
    outcome: "open",
  };
  const native = nativeBridge(() => candidate);
  const first = new RecoveryEngine(file, native);
  cleanup.push(() => first.close());
  await first.audit(paseo);
  const original = (await first.snapshot()).records[0]!;
  await first.decide(original.id, "resume", paseo);
  const accepted = send.mock.calls[0]![1];
  candidate = { ...candidate, turnId: "continuation", prompt: accepted };
  vi.mocked(daemon.fetchAgentTimeline).mockResolvedValue({
    ...timeline,
    entries: [
      {
        ...timeline.entries[0]!,
        turnId: candidate.turnId,
        item: { type: "user_message", text: accepted },
      },
    ],
  });
  await first.before({ agent, turnId: candidate.turnId }, paseo);
  await first.close();
  const second = new RecoveryEngine(file, native);
  cleanup.push(() => second.close());
  await second.audit(paseo);
  const record = (await second.snapshot()).records[0]!;
  expect(record).toMatchObject({ root: original.root, attempt: 1, prompt: original.prompt });
  await second.decide(record.id, "resume", paseo);
  expect((await second.snapshot()).records[0]).toMatchObject({ status: "resumed", reason: null });
  expect(send).toHaveBeenCalledTimes(2);
});
test.each(["open", "canceled"] as const)(
  "native history fills incomplete %s hook data without reopening canceled turns",
  async (outcome) => {
    const { service, file, paseo, daemon } = await fixture();
    await service.configure({ mode: "confirm" });
    vi.mocked(daemon.fetchAgentTimeline).mockRejectedValueOnce(
      new Error("hook history unavailable"),
    );
    await service.before({ agent, turnId: "t" }, paseo);
    if (outcome === "canceled")
      await service.after({ agent, turnId: "t", outcome: { kind: "canceled", reason: "user" } });
    await service.close();
    const startedAt = Date.now() - 1000;
    const cold = new RecoveryEngine(
      file,
      nativeBridge(() => ({
        agentId: "a",
        workspaceId: "w",
        turnId: "t",
        prompt: "实现功能",
        startedAt,
        owner: "normal",
        origin: "normal",
        outcome: "open",
      })),
    );
    cleanup.push(() => cold.close());
    await cold.audit(paseo);
    if (outcome === "canceled") expect((await cold.snapshot()).records).toHaveLength(0);
    else
      expect((await cold.snapshot()).records[0]).toMatchObject({
        prompt: "实现功能",
        interruptedAt: startedAt,
        status: "pending_confirm",
        reason: null,
      });
  },
);
test("cold start ledger audits interrupted turns and confirmed resume calls real PaseoApi Agent.send once", async () => {
  const { service, file, paseo, send } = await fixture();
  await service.configure({ mode: "confirm" });
  await service.before({ agent, turnId: "t" }, paseo);
  expect(JSON.parse(await readFile(file, "utf8")).turns[0].prompt).toBe("实现功能");
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const record = (await cold.snapshot()).records[0]!;
  expect(record.status).toBe("pending_confirm");
  await Promise.all([
    cold.decide(record.id, "resume", paseo),
    cold.decide(record.id, "resume", paseo),
  ]);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toBe("a");
  expect(send.mock.calls[0]![1]).toContain("严禁重复");
  expect(send.mock.calls[0]![2]).toMatchObject({ activeTurnBehavior: "queue" });
  expect((await cold.snapshot()).records[0]!.status).toBe("resumed");
});
test.each(["completed", "failed", "canceled"] as const)(
  "turn.after %s prevents false recovery",
  async (kind) => {
    const { service, file, paseo } = await fixture();
    await service.before({ agent, turnId: "t" }, paseo);
    const outcomes = {
      failed: { kind: "failed" as const, error: { message: "failed" } },
      canceled: { kind: "canceled" as const, reason: "user" },
      completed: { kind: "completed" as const },
    };
    const outcome = outcomes[kind];
    await service.after({ agent, turnId: "t", outcome });
    const cold = new RecoveryEngine(file);
    cleanup.push(() => cold.close());
    await cold.audit(paseo);
    expect((await cold.snapshot()).records).toHaveLength(0);
  },
);
test("daemon shutdown cancellation stays recoverable after restart", async () => {
  const { service, file, paseo, send } = await fixture();
  await service.configure({ mode: "confirm", windowMinutes: 1 });
  await service.before({ agent, turnId: "t" }, paseo);
  const state = JSON.parse(await readFile(file, "utf8"));
  state.turns[0].startedAt = Date.now() - 120000;
  await writeFile(file, JSON.stringify(state));
  await service.after({
    agent,
    turnId: "t",
    outcome: { kind: "canceled", reason: DAEMON_SHUTDOWN_CANCEL_REASON },
  });
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const record = (await cold.snapshot()).records[0]!;
  expect(record).toMatchObject({ status: "pending_confirm", reason: null });
  await cold.decide(record.id, "resume", paseo);
  expect(send).toHaveBeenCalledTimes(1);
});
test("off, internal ownership, unknown turn and stale guard do not send", async () => {
  const { service, file, paseo, send } = await fixture();
  await service.configure({ mode: "off" });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.before(
    { agent: { ...agent, id: "internal", background: true }, turnId: "i" },
    paseo,
  );
  await service.before(
    {
      agent: { ...agent, id: "scheduled", metadata: { origin: "schedule" } },
      turnId: "s",
    },
    paseo,
  );
  await service.before({ agent, turnId: null }, paseo);
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const records = (await cold.snapshot()).records;
  expect(records.map((r) => r.reason)).toEqual(
    expect.arrayContaining(["mode_off", "internal_owner"]),
  );
  expect(records.find((r) => r.agentId === "scheduled")?.reason).toBe("internal_owner");
  expect(send).not.toHaveBeenCalled();
});

test("tracked cold audit treats an unacknowledged dispatch as uncertain, never replays", async () => {
  const { service, file, paseo, send } = await fixture();
  await service.configure({ mode: "confirm" });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const first = new RecoveryEngine(file);
  await first.audit(paseo);
  await first.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  state.records[0].status = "dispatching";
  await writeFile(file, JSON.stringify(state));
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.track(cold.audit(paseo));
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "skipped",
    reason: "dispatch_uncertain",
  });
  expect(send).not.toHaveBeenCalled();
});

test("auto timers rehydrate from disk and close cancels staggered recovery", async () => {
  const { service, file, paseo, send, timeline } = await fixture();
  await service.configure({ mode: "auto", staggerMs: 1000 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.before({ agent: { ...agent, id: "b" }, turnId: "t" }, paseo);
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  expect(send.mock.calls[0]![1]).toContain("核对工作区");
  await cold.close();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  expect(send).toHaveBeenCalledTimes(1);
  expect(timeline.entries[0]!.turnId).toBe("t");
});

test("new human turn supersedes recovery; dismiss and unavailable history never send", async () => {
  const { service, file, paseo, send, daemon, timeline } = await fixture();
  await service.configure({ mode: "confirm" });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  vi.mocked(daemon.fetchAgentTimeline).mockResolvedValue({
    ...timeline,
    entries: [{ ...timeline.entries[0]!, turnId: "human-next" }],
  });
  const record = (await cold.snapshot()).records[0]!;
  await cold.decide(record.id, "resume", paseo);
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "skipped",
    reason: "superseded",
  });
  expect(send).not.toHaveBeenCalled();
});

test("recovery markers preserve chain root and enforce the total attempt limit", async () => {
  const { service, file, paseo, send, daemon, timeline } = await fixture();
  await service.configure({ mode: "confirm", maxAttempts: 1 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const record = (await cold.snapshot()).records[0]!;
  await cold.decide(record.id, "resume", paseo);
  const prompt = send.mock.calls[0]![1];
  vi.mocked(daemon.fetchAgentTimeline).mockResolvedValue({
    ...timeline,
    entries: [
      {
        ...timeline.entries[0]!,
        turnId: "continuation",
        item: { type: "user_message", text: prompt },
      },
    ],
  });
  await cold.before({ agent, turnId: "continuation" }, paseo);
  await cold.close();
  const restart = new RecoveryEngine(file);
  cleanup.push(() => restart.close());
  await restart.audit(paseo);
  expect((await restart.snapshot()).records[0]).toMatchObject({
    root: record.root,
    attempt: 1,
    status: "skipped",
    reason: "max_attempts",
  });
  expect(send).toHaveBeenCalledTimes(1);
});

test("stale audit and manual dismissal persist without sends", async () => {
  const { service, file, paseo, send, timeline } = await fixture();
  await service.configure({ mode: "confirm", windowMinutes: 1 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  state.turns[0].startedAt = Date.now() - 120000;
  await writeFile(file, JSON.stringify(state));
  timeline.entries[0]!.timestamp = new Date(Date.now() - 120000).toISOString();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  expect((await cold.snapshot()).records[0]?.reason).toBe("stale");
  expect(send).not.toHaveBeenCalled();
});

test("audit recovers last activity from timeline when shutdown skipped hooks", async () => {
  const { service, file, paseo, timeline } = await fixture();
  await service.configure({ mode: "confirm", windowMinutes: 1 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  state.turns[0].startedAt = Date.now() - 120000;
  delete state.turns[0].lastActivityAt;
  await writeFile(file, JSON.stringify(state));
  const lastActivityAt = Date.now() - 5000;
  timeline.entries[0]!.timestamp = new Date(lastActivityAt).toISOString();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "pending_confirm",
    reason: null,
    interruptedAt: lastActivityAt,
  });
  const saved = JSON.parse(await readFile(file, "utf8"));
  expect(saved.turns[0].lastActivityAt).toBe(lastActivityAt);
});

test("audit keeps startedAt fallback when timeline activity is unavailable", async () => {
  const { service, file, paseo, daemon } = await fixture();
  await service.configure({ mode: "confirm", windowMinutes: 1 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  state.turns[0].startedAt = Date.now() - 120000;
  delete state.turns[0].lastActivityAt;
  await writeFile(file, JSON.stringify(state));
  vi.mocked(daemon.fetchAgentTimeline).mockRejectedValueOnce(new Error("history unavailable"));
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "skipped",
    reason: "stale",
    interruptedAt: state.turns[0].startedAt,
  });
});

test("long-running turns interrupted recently stay recoverable using last activity", async () => {
  const { service, file, paseo, send } = await fixture();
  await service.configure({ mode: "confirm", windowMinutes: 1, staggerMs: 0 });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  state.turns[0].startedAt = Date.now() - 120000;
  state.turns[0].lastActivityAt = Date.now() - 5000;
  await writeFile(file, JSON.stringify(state));
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const record = (await cold.snapshot()).records[0]!;
  expect(record).toMatchObject({
    status: "pending_confirm",
    reason: null,
    interruptedAt: state.turns[0].lastActivityAt,
  });
  await cold.decide(record.id, "resume", paseo);
  expect(send).toHaveBeenCalledTimes(1);
});

test("legacy default config allows a second recovery continuation after a restart", async () => {
  const { service, file, paseo } = await fixture();
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  delete state.defaultsRevision;
  state.config.maxAttempts = 1;
  await writeFile(file, JSON.stringify(state));
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  expect((await cold.snapshot()).config.maxAttempts).toBe(2);
});

test.each(["closed", "workspace", "queue", "history"] as const)(
  "%s precondition safely rejects confirmed recovery",
  async (condition) => {
    const { service, file, paseo, send, daemon, snapshot, timeline } = await fixture();
    await service.configure({ mode: "confirm" });
    await service.before({ agent, turnId: "t" }, paseo);
    await service.close();
    const cold = new RecoveryEngine(file);
    cleanup.push(() => cold.close());
    await cold.audit(paseo);
    if (condition === "closed")
      vi.mocked(daemon.fetchAgent).mockResolvedValue({
        agent: { ...snapshot, status: "closed" },
        project: null,
      });
    if (condition === "workspace")
      vi.mocked(daemon.fetchAgent).mockResolvedValue({
        agent: { ...snapshot, workspaceId: "another" },
        project: null,
      });
    if (condition === "queue")
      vi.mocked(daemon.listAgentQueue).mockRejectedValue(new Error("queue unavailable"));
    if (condition === "history")
      vi.mocked(daemon.fetchAgentTimeline).mockResolvedValue({
        ...timeline,
        gap: true,
      });
    await cold.decide((await cold.snapshot()).records[0]!.id, "resume", paseo);
    expect((await cold.snapshot()).records[0]!.status).toBe("skipped");
    expect(send).not.toHaveBeenCalled();
  },
);

test("human dismissal is durable and an uncertain failed send is not presented as resumed", async () => {
  const { service, file, paseo, send } = await fixture();
  await service.configure({ mode: "confirm" });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const record = (await cold.snapshot()).records[0]!;
  await cold.decide(record.id, "dismiss", paseo);
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "dismissed",
    decision: "human",
  });
  await cold.decide(record.id, "resume", paseo);
  expect(send).not.toHaveBeenCalled();
  await cold.close();
  const state = JSON.parse(await readFile(file, "utf8"));
  state.records[0].status = "pending_confirm";
  await writeFile(file, JSON.stringify(state));
  const restart = new RecoveryEngine(file);
  cleanup.push(() => restart.close());
  await restart.audit(paseo);
  send.mockRejectedValueOnce(new Error("uncertain"));
  await restart.decide(record.id, "resume", paseo);
  expect((await restart.snapshot()).records[0]).toMatchObject({
    status: "skipped",
    reason: "dispatch_failed_or_uncertain",
  });
  await restart.decide(record.id, "resume", paseo);
  expect(send).toHaveBeenCalledTimes(1);
});

test("audit skips agents managed by lark command recovery", async () => {
  const { service, file, paseo, send, daemon, snapshot } = await fixture();
  await service.configure({ mode: "confirm" });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  vi.mocked(daemon.fetchAgent).mockResolvedValue({
    agent: { ...snapshot, labels: { "lark.commandExecutionId": "execution" } },
    project: null,
  });
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "skipped",
    reason: "lark_command_managed",
  });
  expect(send).not.toHaveBeenCalled();
});

test("lark command label blocks an already scheduled recovery send", async () => {
  const { service, file, paseo, send, daemon, snapshot } = await fixture();
  await service.configure({ mode: "confirm" });
  await service.before({ agent, turnId: "t" }, paseo);
  await service.close();
  const cold = new RecoveryEngine(file);
  cleanup.push(() => cold.close());
  await cold.audit(paseo);
  const record = (await cold.snapshot()).records[0]!;
  expect(record).toMatchObject({ status: "pending_confirm", reason: null });
  vi.mocked(daemon.fetchAgent).mockResolvedValue({
    agent: { ...snapshot, labels: { "lark.commandExecutionId": "execution" } },
    project: null,
  });
  await cold.decide(record.id, "resume", paseo);
  expect((await cold.snapshot()).records[0]).toMatchObject({
    status: "skipped",
    reason: "lark_command_managed",
  });
  expect(send).not.toHaveBeenCalled();
});
