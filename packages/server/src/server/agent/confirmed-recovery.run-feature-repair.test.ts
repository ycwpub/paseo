import { randomUUID } from "node:crypto";
import { chmod, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pino from "pino";
import { describe, expect, test, vi } from "vitest";
import { AgentManager } from "./agent-manager.js";
import type { AgentClient, AgentStreamEvent } from "./agent-sdk-types.js";
import { CodexAppServerAgentSession } from "./providers/codex-app-server-agent.js";
import { createFakeCodexAppServer } from "./providers/codex/test-utils/fake-app-server.js";
import { createAgentInvocationAccounting } from "../usage/agent-invocation-accounting.js";
import { InvocationLedgerStateSchema } from "../usage/invocation-ledger.js";

const originalPrompt = "Original run-only input\nretain whitespace";
const nextPrompt = "New public input\nretain new whitespace";
const attribution = { userId: "run-user", chatId: "run-chat", botId: "run-bot" };
const options = {
  invocationAttribution: attribution,
  outputSchema: { type: "object", properties: { answer: { type: "string" } } },
};

async function fixture() {
  const home = await mkdtemp(join(tmpdir(), "paseo-r2a-run-feature-"));
  await chmod(home, 0o700);
  const requests: Record<string, unknown>[] = [];
  const nativeIds: string[] = [];
  const logger = pino(
    { level: "debug" },
    pino.destination({ dest: join(home, "manager.log"), sync: true }),
  );
  const appServer = createFakeCodexAppServer({
    "model/list": () => ({
      data: [
        {
          id: "gpt-5.1",
          isDefault: true,
          defaultReasoningEffort: "medium",
          serviceTiers: [{ id: "fast", name: "Fast", description: "Faster processing" }],
        },
        { id: "alternative", defaultReasoningEffort: "medium", serviceTiers: [] },
      ],
    }),
    "turn/start": (params) => {
      requests.push(params as Record<string, unknown>);
      const id = randomUUID();
      nativeIds.push(id);
      return { turn: { id } };
    },
    "turn/interrupt": (params) => {
      expect(params).toEqual({ threadId: "thread-1", turnId: nativeIds.at(-1) });
      queueMicrotask(() => terminal("interrupted"));
      return {};
    },
    "turn/steer": () => ({ turnId: nativeIds.at(-1) }),
  });
  const send = (method: string, params: Record<string, unknown>) =>
    appServer.child.stdout.write(JSON.stringify({ method, params }) + "\n");
  function terminal(status: "completed" | "interrupted") {
    send("turn/completed", {
      threadId: "thread-1",
      turn: { id: nativeIds.at(-1), status, error: null, items: [] },
    });
  }
  const config = {
    provider: "codex" as const,
    cwd: home,
    model: "gpt-5.1",
    thinkingOptionId: "high",
    providerOptions: { service_tier: "fast" },
  };
  const session = new CodexAppServerAgentSession(config, null, logger, async () => appServer.child);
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
      models: ["gpt-5.1", "alternative"].map((id) => ({ id, provider: "codex", label: id })),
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
  const events: AgentStreamEvent[] = [];
  const detachProvider = session.subscribe((event) => events.push(event));
  const detach = manager.subscribe(
    (event) => {
      if (event.type === "agent_stream" && event.event.type === "turn_started")
        starts.push(event.event.turnId!);
    },
    { replayState: false },
  );
  const agent = await manager.createAgent(config, undefined, { workspaceId: "run-workspace" });
  const originalConfig = structuredClone(manager.getAgent(agent.id)?.config);
  const original = manager.streamAgent(agent.id, originalPrompt, options);
  await original.next();
  appServer.startsTurn({ threadId: "thread-1", turnId: nativeIds[0] });
  const error = {
    message: "Controlled overload",
    codexErrorInfo: "serverOverloaded",
    additionalDetails: null,
  };
  send("error", { threadId: "thread-1", turnId: nativeIds[0], error, willRetry: false });
  send("turn/completed", {
    threadId: "thread-1",
    turn: { id: nativeIds[0], status: "failed", error, items: [] },
  });
  await original.next();
  const actions = await manager.listAgentRecoveryActions(agent.id);
  expect(actions.map((action) => action.kind)).toEqual(["once", "fixed"]);
  const selected = actions.find((action) => action.kind === "once")!;
  const receipt = await manager.confirmAgentRecoveryAction(agent.id, selected.actionId);
  expect(receipt).toMatchObject({
    status: "accepted",
    nativeTurnId: expect.stringMatching(/^codex-turn-.+-1$/u),
  });
  appServer.startsTurn({ threadId: "thread-1", turnId: nativeIds[1] });
  expect(requests.map((request) => request.model)).toEqual(["gpt-5.1", "alternative"]);
  expect(requests.map((request) => request.serviceTier ?? null)).toEqual(["fast", "default"]);
  return {
    home,
    manager,
    session,
    agent,
    originalConfig,
    appServer,
    requests,
    nativeIds,
    starts,
    events,
    terminal,
    receipt,
    selected,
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
      await original.return();
      await accounting.stop();
      appServer.assertNoErrors();
      await writeFile(
        join(home, "public-wire.json"),
        JSON.stringify(
          { requests, nativeIds, starts, events, port: appServer.requests() },
          null,
          2,
        ),
      );
      console.log(JSON.stringify({ evidence: home, requests: requests.length, nativeIds, starts }));
    },
  };
}

describe("F3 run-only effective feature restoration through public Manager", () => {
  test.each(["replace", "cancel", "steer"] as const)(
    "PUBLIC %s keeps original fast on the next native input and matching physical accounting",
    async (path) => {
      const f = await fixture();
      let next: ReturnType<AgentManager["streamAgent"]> | undefined;
      try {
        if (path === "replace") {
          next = await f.manager.replaceAgentRun(f.agent.id, nextPrompt, options);
        } else {
          if (path === "cancel") {
            expect(await f.manager.cancelAgentRun(f.agent.id)).toMatchObject({
              status: "settled",
            });
          } else {
            expect(await f.manager.steerAgentRun(f.agent.id, "public steer input")).toMatchObject({
              status: "accepted",
            });
            f.terminal("completed");
          }
          await f.manager.listAgentRecoveryActions(f.agent.id);
          await f.manager.flushForShutdown();
          next = f.manager.streamAgent(f.agent.id, nextPrompt, options);
        }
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
        expect(f.manager.getAgent(f.agent.id)?.config).toEqual(f.originalConfig);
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
        expect(f.requests[2]?.input).toEqual([
          { type: "text", text: nextPrompt, text_elements: [] },
        ]);
        const namespace = f.starts[0]?.match(/^codex-turn-(.+)-0$/u)?.[1];
        expect(namespace).toBeTruthy();
        expect(f.starts).toEqual([
          `codex-turn-${namespace}-0`,
          `codex-turn-${namespace}-1`,
          `codex-turn-${namespace}-2`,
        ]);
        expect(new Set(f.nativeIds).size).toBe(3);
        // A retired once request must not dispatch again or overwrite the new native owner.
        const before = structuredClone(f.requests);
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, f.selected.actionId)).toEqual(
          f.receipt,
        );
        expect(f.requests).toEqual(before);
        expect(await f.manager.listAgentRecoveryActions(f.agent.id)).toEqual([]);
        f.terminal("completed");
        await f.manager.listAgentRecoveryActions(f.agent.id);
        await f.manager.flushForShutdown();
        await vi.waitFor(async () => {
          expect((await f.physical()).ledger.rows.at(-1)?.status).toBe("completed");
        });
        const physical = await f.physical();
        expect(physical.recovery.operations).toEqual([
          expect.objectContaining({
            actionId: f.selected.actionId,
            status: "accepted",
            nativeTurnId: f.receipt.nativeTurnId,
          }),
          expect.objectContaining({ kind: "fixed", status: "expired" }),
        ]);
        expect(physical.ledger.rows.map((row) => row.turnId)).toEqual(f.starts);
        expect(physical.ledger.rows.map((row) => row.status)).toEqual([
          "failed",
          path === "steer" ? "completed" : "canceled",
          "completed",
        ]);
        for (const row of physical.ledger.rows) {
          expect(row.completedAt).toBeTruthy();
          expect(row).toMatchObject({
            ...attribution,
            agentId: f.agent.id,
            workspaceId: "run-workspace",
            provider: "codex",
            sessionId: "thread-1",
          });
        }
        f.appServer.assertNoErrors();
      } finally {
        await f.close();
        await next?.return();
      }
    },
  );

  test.each(["model", "mode", "thinking", "feature"] as const)(
    "PUBLIC %s request during awaited model restoration supersedes original effective features",
    async (choice) => {
      const f = await fixture();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const originalSetter = f.session.setModel.bind(f.session);
      const setModel = vi.spyOn(f.session, "setModel").mockImplementation(async (model) => {
        if (model === "gpt-5.1") await gate;
        await originalSetter(model);
      });
      const applyOptions = vi.spyOn(f.session, "applyOptions");
      let mutation: Promise<unknown> | undefined;
      let next: ReturnType<AgentManager["streamAgent"]> | undefined;
      try {
        f.terminal("completed");
        await f.manager.listAgentRecoveryActions(f.agent.id);
        await vi.waitFor(() => expect(setModel).toHaveBeenCalledWith("gpt-5.1"));
        const choose = {
          model: () => f.manager.setAgentModel(f.agent.id, "alternative"),
          mode: () => f.manager.setAgentMode(f.agent.id, "auto"),
          thinking: () => f.manager.setAgentThinkingOption(f.agent.id, "medium"),
          feature: () => f.manager.setAgentOptions(f.agent.id, { service_tier: "default" }),
        };
        mutation = choose[choice]();
        release();
        await mutation;
        await f.manager.flushForShutdown();
        expect(applyOptions.mock.calls).toEqual(
          choice === "feature" ? [[{ service_tier: "default" }]] : [],
        );
        next = f.manager.streamAgent(f.agent.id, nextPrompt, options);
        await next.next();
        expect(f.requests[2]?.model).toBe(choice === "model" ? "alternative" : "gpt-5.1");
        expect(f.requests[2]?.serviceTier).toBe("default");
        const config = f.manager.getAgent(f.agent.id)?.config;
        if (choice === "model") expect(config?.model).toBe("alternative");
        if (choice === "mode") expect(config?.modeId).toBe("auto");
        if (choice === "thinking") {
          expect(config?.thinkingOptionId).toBe("medium");
          expect(f.requests[2]?.effort).toBe("medium");
        }
        if (choice === "feature") {
          expect(config?.providerOptions?.service_tier).toBe("default");
        }
        const requests = structuredClone(f.requests);
        expect(await f.manager.confirmAgentRecoveryAction(f.agent.id, f.selected.actionId)).toEqual(
          f.receipt,
        );
        expect(f.requests).toEqual(requests);
        f.terminal("completed");
        await f.manager.listAgentRecoveryActions(f.agent.id);
        await f.manager.flushForShutdown();
        await vi.waitFor(async () =>
          expect((await f.physical()).ledger.rows.at(-1)?.status).toBe("completed"),
        );
        expect((await f.physical()).ledger.rows.map((row) => row.turnId)).toEqual(f.starts);
        f.appServer.assertNoErrors();
      } finally {
        release();
        await mutation;
        await f.close();
        await next?.return();
      }
    },
  );
});
