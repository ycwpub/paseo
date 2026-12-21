import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentSessionConfig, AgentStreamEvent } from "./agent-sdk-types.js";
import { CodexAppServerAgentSession } from "./providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./providers/codex/test-utils/fake-app-server.js";
import { createAgentInvocationAccounting } from "../usage/agent-invocation-accounting.js";
import { InvocationLedgerStateSchema } from "../usage/invocation-ledger.js";

type Ack = "missing" | "padded" | "reused" | "fresh" | "buffered";
const originalPrompt = "Original immutable input\nretain whitespace";
const attribution = { userId: "ack-user", chatId: "ack-chat", botId: "ack-bot" };
const options = {
  invocationAttribution: attribution,
  outputSchema: { type: "object", properties: { answer: { type: "string" } } },
};

async function fixture(ack: Ack, config: Partial<AgentSessionConfig> = {}) {
  const home = await mkdtemp(join(tmpdir(), "paseo-r2a-ack-fast-"));
  await chmod(home, 0o700);
  const originalId = randomUUID();
  const replacementId = randomUUID();
  const requests: Record<string, unknown>[] = [];
  const nativeIds: string[] = [];
  const logger = pino(
    { level: "debug" },
    pino.destination({ dest: join(home, "manager.log"), sync: true }),
  );
  const appServer = createFakeCodexAppServer({
    "collaborationMode/list": () => ({
      data: config.providerOptions?.plan_mode ? [{ name: "Plan", mode: "plan" }] : [],
    }),
    "model/list": () => ({
      data: [
        {
          id: config.model ?? "original",
          isDefault: true,
          defaultReasoningEffort: "medium",
          serviceTiers: [{ id: "fast", name: "Fast", description: "Faster processing" }],
        },
        { id: "alternative", defaultReasoningEffort: "medium", serviceTiers: [] },
      ],
    }),
    "turn/start": (params) => {
      requests.push(params as Record<string, unknown>);
      const id = [originalId, replacementId][requests.length - 1] ?? randomUUID();
      nativeIds.push(id);
      if (requests.length === 2) {
        if (ack === "missing") return { turn: { id: null } };
        if (ack === "padded") return { turn: { id: ` ${id} ` } };
        if (ack === "reused") return { turn: { id: originalId } };
      }
      return { turn: { id } };
    },
  });
  const send = (method: string, params: Record<string, unknown>) =>
    appServer.child.stdout.write(JSON.stringify({ method, params }) + "\n");
  if (ack === "buffered") {
    appServer.child.stdin.on("data", (chunk) => {
      const request = JSON.parse(String(chunk));
      if (request.method !== "turn/start") return;
      const id = nativeIds.at(-1)!;
      queueMicrotask(() =>
        appServer.child.stdout.write(
          [
            { id: request.id, result: { turn: { id } } },
            { method: "turn/started", params: { threadId: "thread-1", turn: { id } } },
          ]
            .map((frame) => JSON.stringify(frame))
            .join("\n") + "\n",
        ),
      );
    });
  }
  const session = new CodexAppServerAgentSession(
    { provider: "codex", cwd: home, model: "original", thinkingOptionId: "high", ...config },
    null,
    logger,
    async () => appServer.child,
  );
  const client: AgentClient = {
    provider: "codex",
    capabilities: session.capabilities,
    isAvailable: async () => true,
    createSession: async () => {
      await session.connect();
      return session;
    },
    resumeSession: async () => session,
    fetchCatalog: async () => ({
      models: [config.model ?? "original", "alternative"].map((id) => ({
        id,
        provider: "codex",
        label: id,
      })),
      modes: [],
    }),
  };
  const accounting = createAgentInvocationAccounting(home, logger);
  const manager = new AgentManager({
    paseoHome: home,
    clients: { codex: client },
    logger,
    paseoToolsEnabled: false,
    invocationAccounting: accounting.accounting,
    agentStreamCoalesceWindowMs: 0,
  });
  accounting.attach(manager);
  const starts: string[] = [];
  const providerEvents: AgentStreamEvent[] = [];
  const detachProvider = session.subscribe((event) => providerEvents.push(event));
  const detach = manager.subscribe(
    (event) => {
      if (
        event.type === "agent_stream" &&
        event.event.type === "turn_started" &&
        event.event.turnId
      )
        starts.push(event.event.turnId);
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(
    { provider: "codex", cwd: home, model: "original", thinkingOptionId: "high", ...config },
    undefined,
    { workspaceId: "ack-workspace" },
  );
  const stream = manager.streamAgent(agent.id, originalPrompt, options);
  await stream.next();
  appServer.startsTurn({ threadId: "thread-1", turnId: originalId });
  const error = {
    message: "Controlled overload",
    codexErrorInfo: "serverOverloaded",
    additionalDetails: null,
  };
  send("error", { threadId: "thread-1", turnId: originalId, error, willRetry: false });
  send("turn/completed", {
    threadId: "thread-1",
    turn: { id: originalId, status: "failed", error, items: [] },
  });
  await stream.next();
  const actions = await manager.listAgentRecoveryActions(agent.id);
  expect(actions.map((action) => action.kind)).toEqual(["once", "fixed"]);
  return {
    home,
    session,
    manager,
    agent,
    actions,
    requests,
    nativeIds,
    starts,
    providerEvents,
    appServer,
    send,
    async physical() {
      const recovery = JSON.parse(
        await readFile(join(home, "runtime", "confirmed-recovery.json"), "utf8"),
      );
      const ledger = InvocationLedgerStateSchema.parse(
        JSON.parse(await readFile(join(home, "usage", "invocations.json"), "utf8")),
      );
      return { recovery, ledger };
    },
    async close() {
      detach();
      detachProvider();
      manager.prepareForShutdown();
      await session.close();
      await manager.closeAgent(agent.id);
      await manager.flushForShutdown();
      await stream.return();
      await accounting.stop();
      appServer.assertNoErrors();
      console.log(
        JSON.stringify({
          evidence: home,
          ack,
          requests: requests.length,
          nativeIds,
          providerEvents,
        }),
      );
    },
  };
}

function turnIds(f: Awaited<ReturnType<typeof fixture>>) {
  const namespace = f.starts[0]?.match(/^codex-turn-(.+)-0$/u)?.[1];
  expect(namespace).toBeTruthy();
  return [0, 1, 2].map((index) => `codex-turn-${namespace}-${index}`);
}

describe("F1 response-owned native acknowledgement", () => {
  test.each(["missing", "padded", "reused"] as const)(
    "Provider rejects %s acknowledgement before logical success",
    async (ack) => {
      const f = await fixture(ack);
      try {
        await expect(f.session.startTurn("direct successor")).rejects.toThrow(/acknowledgement/);
        const [turn0] = turnIds(f);
        expect(f.providerEvents.filter((event) => event.type === "turn_started")).toEqual([
          { type: "turn_started", provider: "codex", turnId: turn0 },
        ]);
        expect(f.requests).toHaveLength(2);
      } finally {
        await f.close();
      }
    },
  );

  test.each(["missing", "padded", "reused"] as const)(
    "public Manager keeps %s dispatch unknown with no fixed commit or replay",
    async (ack) => {
      const f = await fixture(ack);
      try {
        const selected = f.actions.find((action) => action.kind === "fixed")!;
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId);
        expect(receipt).toMatchObject({ status: "unknown", actionId: selected.actionId });
        const [turn0] = turnIds(f);
        expect(receipt).not.toHaveProperty("nativeTurnId");
        expect(f.starts).toEqual([turn0]);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual({
          modelId: "original",
          source: "config",
          revision: 0,
        });
        expect(f.manager.getAgent(f.agent.id)?.config.model).toBe("original");
        const physical = await f.physical();
        expect(
          physical.recovery.operations.find(
            (op: { actionId: string }) => op.actionId === selected.actionId,
          ),
        ).toMatchObject({ status: "unknown" });
        expect(physical.ledger.rows).toHaveLength(2);
        expect(
          physical.ledger.rows.every((row) => row.status === "failed" && row.completedAt),
        ).toBe(true);
        expect(physical.ledger.rows[0]?.turnId).toBe(turn0);
        expect(physical.ledger.rows[1]?.turnId).toBeUndefined();
        for (const row of physical.ledger.rows) {
          expect(row).toMatchObject({
            ...attribution,
            agentId: f.agent.id,
            workspaceId: "ack-workspace",
            provider: "codex",
          });
          expect(row.nativeAccounting?.observations ?? []).toEqual([]);
        }
        expect(f.requests[1]).toMatchObject({
          model: "alternative",
          input: f.requests[0]?.input,
          outputSchema: options.outputSchema,
        });
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId)).toEqual(
          receipt,
        );
        expect(f.requests).toHaveLength(2);
        expect((await f.physical()).ledger.rows).toEqual(physical.ledger.rows);
      } finally {
        await f.close();
      }
    },
  );

  test.each(["fresh", "buffered"] as const)(
    "public Manager accepts %s response with canonical ownership and accounting",
    async (ack) => {
      const f = await fixture(ack);
      try {
        const selected = f.actions.find((action) => action.kind === "fixed")!;
        const receipt = await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId);
        const [turn0, turn1] = turnIds(f);
        expect(receipt).toMatchObject({ status: "accepted", nativeTurnId: turn1 });
        expect(f.starts).toEqual([turn0, turn1]);
        expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual({
          modelId: "alternative",
          source: "recovery-fixed",
          revision: 1,
        });
        const id = f.nativeIds[1]!;
        f.send("thread/tokenUsage/updated", {
          threadId: "thread-1",
          turnId: id,
          tokenUsage: { total: { inputTokens: 9, cachedInputTokens: 0, outputTokens: 2 } },
        });
        f.send("turn/completed", {
          threadId: "thread-1",
          turn: { id, status: "completed", items: [] },
        });
        await f.manager.listAgentRecoveryActions(f.agent.id);
        await f.manager.flushForShutdown();
        await vi.waitFor(async () => {
          expect((await f.physical()).ledger.rows[1]?.status).toBe("completed");
        });
        const physical = await f.physical();
        expect(
          physical.recovery.operations.find(
            (op: { actionId: string }) => op.actionId === selected.actionId,
          ),
        ).toMatchObject({ status: "accepted", nativeTurnId: turn1 });
        expect(physical.ledger.rows.map((row) => row.turnId)).toEqual([turn0, turn1]);
        expect(physical.ledger.rows.map((row) => row.status)).toEqual(["failed", "completed"]);
        expect(physical.ledger.rows[1]).toMatchObject({
          ...attribution,
          sessionId: "thread-1",
          workspaceId: "ack-workspace",
        });
        expect(physical.ledger.rows[1]?.nativeAccounting?.observations.length).toBe(3);
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId)).toEqual(
          receipt,
        );
        expect(f.requests).toHaveLength(2);
      } finally {
        await f.close();
      }
    },
  );
});

async function confirmOnce(f: Awaited<ReturnType<typeof fixture>>) {
  const selected = f.actions.find((action) => action.kind === "once")!;
  const [, turn1] = turnIds(f);
  expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, selected.actionId)).toMatchObject({
    status: "accepted",
    nativeTurnId: turn1,
  });
  expect(f.requests.map((request) => request.model)).toEqual(["gpt-5.1", "alternative"]);
  expect(f.requests.map((request) => request.serviceTier ?? null)).toEqual(["fast", "default"]);
}

async function completeOnce(f: Awaited<ReturnType<typeof fixture>>) {
  f.send("turn/completed", {
    threadId: "thread-1",
    turn: { id: f.nativeIds[1], status: "completed", error: null, items: [] },
  });
  await f.manager.listAgentRecoveryActions(f.agent.id);
  await f.manager.flushForShutdown();
}

describe("F2 owned once effective feature restoration", () => {
  test("next public native request restores original fast tier without rewriting permanent config", async () => {
    const f = await fixture("fresh", {
      model: "gpt-5.1",
      providerOptions: { service_tier: "fast" },
    });
    let next: ReturnType<AgentManager["streamAgent"]> | undefined;
    try {
      const originalConfig = structuredClone(f.manager.getAgent(f.agent.id)?.config);
      await confirmOnce(f);
      await completeOnce(f);
      next = f.manager.streamAgent(f.agent.id, "next public input");
      await next.next();
      expect(f.requests.map((request) => request.model)).toEqual([
        "gpt-5.1",
        "alternative",
        "gpt-5.1",
      ]);
      expect(f.requests.map((request) => request.serviceTier ?? null)).toEqual([
        "fast",
        "default",
        "fast",
      ]);
      expect(f.manager.getAgent(f.agent.id)?.effectiveOptions).toMatchObject({
        service_tier: "fast",
      });
      expect(f.manager.getAgent(f.agent.id)?.config).toEqual(originalConfig);
      expect(f.manager.getAgentRecoveryPolicy(f.agent.id)).toEqual({
        modelId: "gpt-5.1",
        source: "config",
        revision: 0,
      });
      expect(f.requests[1]).toMatchObject({
        input: f.requests[0]?.input,
        outputSchema: options.outputSchema,
        effort: "high",
      });
    } finally {
      await f.close();
      await next?.return();
    }
  });

  test("later public feature choice wins before owned terminal with no old reapply", async () => {
    const f = await fixture("fresh", {
      model: "gpt-5.1",
      providerOptions: { service_tier: "fast" },
    });
    const applyOptions = vi.spyOn(f.session, "applyOptions");
    let next: ReturnType<AgentManager["streamAgent"]> | undefined;
    try {
      await confirmOnce(f);
      await f.manager.setAgentOptions(f.agent.id, { service_tier: "default" });
      await completeOnce(f);
      next = f.manager.streamAgent(f.agent.id, "input after explicit feature choice");
      await next.next();
      expect(applyOptions.mock.calls).toEqual([[{ service_tier: "default" }]]);
      expect(f.requests[2]?.serviceTier).toBe("default");
      expect(f.manager.getAgent(f.agent.id)?.config.providerOptions?.service_tier).toBe("default");
    } finally {
      await f.close();
      await next?.return();
    }
  });

  test("public choice during awaited feature restore wins and stops remaining old feature writes", async () => {
    const f = await fixture("fresh", {
      model: "gpt-5.1",
      providerOptions: { service_tier: "fast", plan_mode: true },
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const originalApply = f.session.applyOptions.bind(f.session);
    const applyOptions = vi.spyOn(f.session, "applyOptions").mockImplementation(async (patch) => {
      if (patch.service_tier === "fast") await gate;
      return originalApply(patch);
    });
    let choice: Promise<void> | undefined;
    let terminal: Promise<void> | undefined;
    let next: ReturnType<AgentManager["streamAgent"]> | undefined;
    try {
      await confirmOnce(f);
      terminal = completeOnce(f);
      await vi.waitFor(() => expect(applyOptions).toHaveBeenCalledWith({ service_tier: "fast" }));
      choice = f.manager.setAgentOptions(f.agent.id, { plan_mode: false });
      release();
      await terminal;
      await choice;
      next = f.manager.streamAgent(f.agent.id, "input after awaited explicit choice");
      await next.next();
      expect(applyOptions.mock.calls).toEqual([[{ service_tier: "fast" }], [{ plan_mode: false }]]);
      expect(f.manager.getAgent(f.agent.id)?.config.providerOptions?.plan_mode).toBe(false);
    } finally {
      release();
      await terminal;
      await choice;
      await f.close();
      await next?.return();
    }
  });
});
