import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";
import { createPaseoApi, type PaseoApi } from "@getpaseo/client";
import type { PluginRpcContract } from "@getpaseo/plugin";
import { resolveDaemonVersion } from "../../daemon-version.js";
import { createTestAgentClient } from "../../test-utils/fake-agent-client.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { BuiltinPluginLoader } from "./index.js";
import {
  companionCommandRpc,
  companionSnapshotRpc,
  companionStateSchema,
} from "../../../../../../plugins/agent-dock-workbench/shared/companion.js";
import {
  boardsCreate,
  boardsGet,
  boardsList,
  boardsMutate,
  boardsWatch,
} from "../../../../../../plugins/agent-dock-workbench/shared/boards.js";
import { channelsStateRpc } from "../../../../../../plugins/agent-dock-workbench/shared/channels.js";
import {
  modelStateRpc,
  traceExportRpc,
} from "../../../../../../plugins/agent-dock-workbench/shared/creative.js";
import { notificationsGet } from "../../../../../../plugins/agent-dock-workbench/shared/notifications.js";
import { recoveryGet } from "../../../../../../plugins/agent-dock-workbench/shared/recovery.js";
import {
  ingressResult,
  routerGet,
  routerMutate,
  routerState,
  sourceEnvelope,
} from "../../../../../../plugins/agent-dock-workbench/shared/router.js";
import { runtimeStateRpc } from "../../../../../../plugins/agent-dock-workbench/shared/runtime.js";

const PLUGIN_ID = "agent-dock-workbench";
const POLL = { timeout: 20_000, interval: 100 };

describe("bundled AgentDock workbench through the native daemon", () => {
  let daemon: TestPaseoDaemon;
  let client: DaemonClient;
  let paseo: PaseoApi;
  let dataDirectory: string;

  async function rpc<Input extends z.ZodType, Output extends z.ZodType>(
    contract: PluginRpcContract<Input, Output>,
    input: z.input<Input>,
  ): Promise<z.output<Output>> {
    return contract.output.parseAsync(
      await client.invokePluginRpc(PLUGIN_ID, contract.name, input),
    );
  }

  async function reload() {
    expect(await client.reloadPlugin(PLUGIN_ID)).toMatchObject({
      id: PLUGIN_ID,
      status: "running",
    });
  }

  beforeAll(async () => {
    // Only the provider is fake. The daemon, WS SDK, plugin process and stores are real.
    daemon = await createTestPaseoDaemon({
      agentClients: { claude: createTestAgentClient("claude") },
      builtinPlugins: new BuiltinPluginLoader(undefined, [PLUGIN_ID]),
      pluginsEnabled: true,
      logger: pino({ level: "error" }),
      mcpEnabled: false,
      relayEnabled: false,
    });
    dataDirectory = path.join(daemon.paseoHome, "plugin-settings", PLUGIN_ID, "data");
    client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: resolveDaemonVersion(import.meta.url),
    });
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    paseo = createPaseoApi(client);
    expect(await client.getPluginCatalog()).toEqual([
      expect.objectContaining({ id: PLUGIN_ID, builtin: true }),
    ]);
  }, 60_000);

  afterAll(async () => {
    try {
      await client?.close();
    } finally {
      await daemon?.close();
    }
  }, 60_000);

  test("companion.snapshot returns the validated domain state", async () => {
    expect(await rpc(companionSnapshotRpc, {})).toMatchObject({
      version: 1,
      companions: [],
      tasks: [],
      routing: { profiles: [] },
    });
  });

  test("boards.list returns validated native board records", async () => {
    const boards = await rpc(boardsList, {});
    expect(boards.length).toBeGreaterThan(0);
    expect(boards.some((board) => board.isDefault)).toBe(true);
  });

  test("router.get returns the validated domain state", async () => {
    expect(await rpc(routerGet, {})).toMatchObject({ sources: [], events: [], cases: [] });
  });

  test("notifications.get returns the validated domain state without sending", async () => {
    const state = await rpc(notificationsGet, {});
    expect(state.config.webhooks).toEqual([]);
    expect(state.limitations).toEqual(expect.any(Array));
  });

  test("recovery.get returns the validated domain state without resuming", async () => {
    expect(await rpc(recoveryGet, {})).toMatchObject({ records: [], auditError: null });
  });

  test("creative.model.state returns the validated domain state without discovery", async () => {
    expect(await rpc(modelStateRpc, { discover: false })).toMatchObject({
      configured: false,
      candidates: [],
    });
  });

  test("runtime.state returns the validated domain state without OS changes", async () => {
    expect(await rpc(runtimeStateRpc, {})).toMatchObject({
      metrics: [],
      deferred: [],
      keepAwake: { enabled: false, keepDisplay: false },
      keepAwakeActive: false,
    });
  });

  test("channels.state unwraps native status rather than returning an RPC envelope", async () => {
    const native = await client.getLarkChannelStatus();
    expect(native.error).toBeNull();
    expect(native.status).not.toBeNull();
    const bridge = await paseo.channels!.lark.status();
    expect(bridge).toEqual(native.status);
    expect(bridge).not.toHaveProperty("status");
    const state = await rpc(channelsStateRpc, {});
    expect(state).toMatchObject({
      available: true,
      error: null,
      activeBotId: native.status!.activeBotId,
      bots: native.status!.bots,
      diagnostics: [],
    });
  });

  test("adopts a native Agent and starts a task after durable timeline metrics", async () => {
    const main = await paseo.agents.create({
      config: { provider: "claude/test-model" },
      cwd: daemon.paseoHome,
      title: "Native E2E coordinator (fake provider)",
    });
    expect(await main.refresh()).not.toBeNull();
    const adopted = await rpc(companionCommandRpc, {
      type: "main.adopt",
      agentId: main.id,
      name: "Native E2E companion",
    });
    expect(adopted.mainAgentId).toBe(main.id);
    expect(adopted.companions).toEqual([
      expect.objectContaining({ agentId: main.id, state: "active", rounds: 0 }),
    ]);

    await main.send("Native E2E coordinator round before metrics");
    expect((await main.waitForFinish(15_000)).status).toBe("idle");
    await expect
      .poll(async () => (await rpc(companionSnapshotRpc, {})).metrics?.rounds, POLL)
      .toBe(1);
    const measured = await rpc(companionSnapshotRpc, {});
    expect(measured.metrics!.events).toBeGreaterThan(0);
    expect(measured.timelineProgress).toMatchObject({
      agentId: main.id,
      eventKeys: expect.any(Array),
      compactionKeys: expect.any(Array),
    });
    const disk = companionStateSchema.parse(
      JSON.parse(await readFile(path.join(dataDirectory, "companion.json"), "utf8")),
    );
    expect(disk.timelineProgress).toEqual(measured.timelineProgress);

    const planned = await rpc(companionCommandRpc, {
      type: "task.plan",
      title: "Native E2E delegated task",
      notes: "Use the fake provider; do not execute external operations.",
      doneWhen: ["A native assistant message is persisted"],
      inheritCwd: true,
    });
    const taskId = planned.tasks[0]!.id;
    expect(planned.tasks[0]).toMatchObject({ state: "planned", ownerAgentId: main.id });
    const started = await rpc(companionCommandRpc, { type: "task.start", taskId });
    const childId = started.tasks.find((task) => task.id === taskId)!.agentId!;
    expect(childId).not.toBe(main.id);
    const child = paseo.agents.ref(childId);
    expect((await child.waitForFinish(15_000)).status).toBe("idle");
    await expect
      .poll(async () => (await rpc(companionSnapshotRpc, {})).tasks[0]?.state, POLL)
      .toBe("review");
    const finished = await rpc(companionSnapshotRpc, {});
    expect(finished.tasks[0]).toMatchObject({ agentId: childId, round: 1, state: "review" });
    expect(finished.tasks[0]).not.toHaveProperty("dispatch");
    expect(finished.processedTurns.some((key) => key.startsWith(`${childId}:`))).toBe(true);
    const timeline = await child.timeline.refetch({ direction: "tail", limit: 100 });
    expect(timeline.error).toBeFalsy();
    expect(timeline.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ item: expect.objectContaining({ type: "user_message" }) }),
        expect.objectContaining({ item: expect.objectContaining({ type: "assistant_message" }) }),
      ]),
    );
    await expect
      .poll(async () => (await rpc(runtimeStateRpc, {})).metrics, POLL)
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({ agentId: main.id }),
          expect.objectContaining({ agentId: childId }),
        ]),
      );

    await reload();
    const restored = await rpc(companionSnapshotRpc, {});
    expect(restored.mainAgentId).toBe(main.id);
    expect(restored.tasks[0]).toMatchObject({ id: taskId, agentId: childId, state: "review" });
    expect(restored.timelineProgress).toEqual(finished.timelineProgress);
  }, 60_000);

  test("creates a board, receives a mutation subscription and persists across reload", async () => {
    const created = await rpc(boardsCreate, { name: "Native E2E board", template: "blank" });
    const boardId = created.board.id;
    const events: Array<z.output<typeof boardsWatch.event>> = [];
    const errors: string[] = [];
    const subscription = client.observePluginRpc(PLUGIN_ID, boardsWatch.name, { boardId });
    subscription.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event") {
          events.push(boardsWatch.event.parse(message.payload.event));
        } else if (message.type === "plugin.rpc.closed" && message.payload.error) {
          errors.push(message.payload.error);
        }
      },
    });
    try {
      await subscription.ready;
      const mutationId = "native-e2e-board-mutation";
      const changed = await rpc(boardsMutate, {
        op: "board.update",
        boardId,
        expectedRevision: created.board.revision,
        clientMutationId: mutationId,
        patch: { description: "Persisted through native plugin reload" },
      });
      expect(changed.warnings).toEqual([]);
      expect(changed.board!.board.revision).toBeGreaterThan(created.board.revision);
      await expect
        .poll(() => events, POLL)
        .toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              events: expect.arrayContaining([
                expect.objectContaining({
                  boardId,
                  eventType: "board.mutated",
                  clientMutationId: mutationId,
                }),
              ]),
            }),
          ]),
        );
      expect(
        events.some((event) => event.board?.board.description === changed.board!.board.description),
      ).toBe(true);
      expect(errors).toEqual([]);
      await subscription.release();
      await reload();
      const restored = await rpc(boardsGet, { boardId });
      expect(restored.board).toEqual(changed.board!.board);
      expect((await rpc(boardsList, {})).filter((board) => board.id === boardId)).toHaveLength(1);
    } finally {
      await subscription.release();
    }
  }, 30_000);

  test("signed raw HTTP reaches plugin ingress once and survives reload", async () => {
    const sourceId = "native-e2e-source";
    const secret = "native-e2e-local-only-signing-secret";
    const saved = await rpc(routerMutate, {
      op: "source.save",
      source: {
        id: sourceId,
        name: "Native E2E signed source",
        kind: "webhook",
        enabled: true,
        config: { dryRun: true, cwd: daemon.paseoHome },
        secrets: { signingSecret: secret },
      },
    });
    expect(saved.sources).toEqual([
      expect.objectContaining({ id: sourceId, enabled: true, hasSigningSecret: true }),
    ]);
    expect(JSON.stringify(saved)).not.toContain(secret);
    const envelope = sourceEnvelope.parse({
      specVersion: "agentdock.source.v1",
      sourceId,
      eventId: "native-e2e-event",
      eventType: "issue.created",
      dedupeKey: "native-e2e-dedupe",
      occurredAt: new Date().toISOString(),
      object: { type: "issue", id: "native-e2e-issue", title: "Native HTTP test" },
      payload: { note: "Raw JSON whitespace is part of the HMAC input" },
      traceId: "native-e2e-trace",
    });
    const body = `${JSON.stringify(envelope, null, 2)}\n`;
    const signature = `sha256=${createHmac("sha256", secret).update(body, "utf8").digest("hex")}`;
    const post = (suffix: string, signed = signature, content = body) =>
      fetch(`http://127.0.0.1:${daemon.port}/api/sources/${sourceId}/${suffix}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-agentdock-signature": signed,
          "x-agentdock-timestamp": String(Date.now()),
        },
        body: content,
        signal: AbortSignal.timeout(10_000),
      });
    const invalid = await post("events", "sha256=invalid");
    expect(invalid.status).toBe(401);
    expect(await invalid.json()).toMatchObject({ error: { code: "INVALID_SIGNATURE" } });
    const reserialized = await post("events", signature, JSON.stringify(envelope));
    expect(reserialized.status).toBe(401);
    await reserialized.arrayBuffer();
    expect((await rpc(routerGet, {})).events).toEqual([]);

    const dryRun = await post("events/test");
    expect(dryRun.status).toBe(200);
    expect(await dryRun.json()).toMatchObject({ envelope, decision: expect.any(Object) });
    expect((await rpc(routerGet, {})).events).toEqual([]);

    const accepted = await post("events");
    expect(accepted.status).toBe(202);
    const result = ingressResult.parse(await accepted.json());
    expect(result).toMatchObject({ accepted: true, duplicate: false });
    const duplicate = await post("events");
    expect(duplicate.status).toBe(200);
    expect(ingressResult.parse(await duplicate.json())).toMatchObject({
      eventId: result.eventId,
      duplicate: true,
    });
    const before = await rpc(routerGet, {});
    expect(before.events).toHaveLength(1);
    expect(before.events[0]).toMatchObject({ id: result.eventId, sourceId, envelope });
    const persisted = routerState.parse(
      JSON.parse(await readFile(path.join(dataDirectory, "router.json"), "utf8")),
    );
    expect(persisted.events).toHaveLength(1);
    expect(persisted.events[0]!.envelope).toEqual(envelope);
    await reload();
    const restored = await rpc(routerGet, {});
    expect(restored.events).toEqual(before.events);
    expect(restored.sources[0]).toMatchObject({ id: sourceId, hasSigningSecret: true });
    const replay = await post("events");
    expect(replay.status).toBe(200);
    expect(ingressResult.parse(await replay.json())).toMatchObject({
      eventId: result.eventId,
      duplicate: true,
    });
    expect((await rpc(routerGet, {})).events).toHaveLength(1);
  }, 30_000);

  test("exports real canonical timeline pages with redaction, not invented provider data", async () => {
    const agent = await paseo.agents.create({
      config: { provider: "claude/test-model" },
      cwd: daemon.paseoHome,
      title: "Native E2E trace (fake provider)",
    });
    const secret = "sk-nativefixture123456789";
    await agent.send(`Native trace marker; api_key=${secret}`);
    expect((await agent.waitForFinish(15_000)).status).toBe("idle");
    const native = await agent.timeline.refetch({
      direction: "tail",
      limit: 100,
      projection: "canonical",
    });
    expect(native.error).toBeFalsy();
    const exported = await rpc(traceExportRpc, { agentId: agent.id, format: "json", pageSize: 1 });
    expect(exported.contentType).toBe("application/json");
    expect(exported.snapshotMaxSequence).toBe(native.window.maxSeq);
    expect(exported.redactionCount).toBeGreaterThan(0);
    expect(exported.content).not.toContain(secret);
    expect(exported.content).toContain("Native trace marker");
    const trace = z
      .object({
        format: z.literal("paseo.creative.trace"),
        metadata: z.object({ agentId: z.string(), epoch: z.string() }),
        events: z.array(z.object({ seq: z.number(), item: z.object({ type: z.string() }) })),
      })
      .parse(JSON.parse(exported.content));
    expect(trace.metadata).toMatchObject({ agentId: agent.id, epoch: native.epoch });
    expect(trace.events.map((event) => [event.seq, event.item.type])).toEqual(
      native.entries.map((entry) => [entry.seqStart, entry.item.type]),
    );
    expect(exported.gaps.length).toBeGreaterThan(0);
  }, 30_000);
});
