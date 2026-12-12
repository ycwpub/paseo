import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { createPaseoApi } from "@getpaseo/client";
import { nativeLarkConfigSchema } from "@getpaseo/plugin/server";
import { AgentStorage, parseStoredAgentRecord } from "../../../agent/agent-storage.js";
import { createStoredAgentTimeline, timelineSchema } from "../../../agent/timeline/index.js";
import { openDaemonDatabase } from "../../../database/index.js";
import { BuiltinPluginLoader } from "../../../plugins/builtin/index.js";
import { resolveDaemonVersion } from "../../../daemon-version.js";
import { DaemonClient } from "../../../test-utils/daemon-client.js";
import { createTestAgentClient } from "../../../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "../../../test-utils/paseo-daemon.js";
import {
  recoveryConfigSchema,
  recoverySnapshotSchema,
} from "../../../../../../../plugins/agent-dock-workbench/shared/recovery.js";
import {
  NativeWorkbenchLark,
  type NativeWorkbenchLarkDependencies,
} from "./native-notifications.js";

const interruptedId = "a1111111-1111-4111-8111-111111111111";
const stoppedId = "a2222222-2222-4222-8222-222222222222";
const stoppedLaterId = "a3333333-3333-4333-8333-333333333333";

it("recovers historical native turns through the real daemon exactly once, never a stopped turn", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "workbench-restart-e2e-"));
  const home = path.join(root, ".paseo");
  const data = path.join(home, "plugin-settings", "agent-dock-workbench", "data");
  const logger = pino({ level: "error" });
  let daemon: TestPaseoDaemon | undefined;
  let client: DaemonClient | undefined;
  try {
    await mkdir(data, { recursive: true });
    const storage = new AgentStorage(path.join(home, "agents"), logger);
    await storage.initialize();
    const at = new Date().toISOString();
    const database = openDaemonDatabase({
      path: path.join(home, "paseo.db"),
      modules: [timelineSchema],
      logger,
    });
    try {
      const timeline = createStoredAgentTimeline(database);
      for (const [id, outcome] of [
        [interruptedId, "running"],
        [stoppedId, "canceled"],
        [stoppedLaterId, "running"],
      ] as const) {
        await storage.upsert(
          parseStoredAgentRecord({
            id,
            provider: "claude",
            cwd: home,
            createdAt: at,
            updatedAt: at,
            lastStatus: "running",
            lastTurnOutcome: outcome,
          }),
        );
        await timeline.create({ agentId: id }, { epoch: `epoch-${id}` });
        await timeline.ingest(
          { agentId: id },
          {
            provider: "claude",
            timestamp: at,
            turnId: `turn-${id}`,
            providerPromptText: `Finish native work ${id}`,
            item: {
              type: "user_message",
              text: `Finish native work ${id}`,
              messageId: `prompt-${id}`,
            },
          },
        );
      }
    } finally {
      database.close();
    }
    await storage.flush();
    await writeFile(
      path.join(data, "recovery.json"),
      JSON.stringify({
        config: recoveryConfigSchema.parse({ mode: "confirm" }),
        turns: [],
        records: [],
        auditError: null,
      }),
    );
    const onStartTurn = vi.fn();
    daemon = await createTestPaseoDaemon({
      paseoHomeRoot: root,
      cleanup: false,
      agentClients: { claude: createTestAgentClient("claude", { onStartTurn }) },
      builtinPlugins: new BuiltinPluginLoader(undefined, ["agent-dock-workbench"]),
      pluginsEnabled: true,
      resumeOnStartup: true,
      logger,
      mcpEnabled: false,
      relayEnabled: false,
    });
    client = new DaemonClient({
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      appVersion: resolveDaemonVersion(import.meta.url),
    });
    await client.connect();
    await client.fetchAgents({ subscribe: {} });
    const rpc = async (method: string, input: unknown = {}) =>
      recoverySnapshotSchema.parse(
        await client!.invokePluginRpc("agent-dock-workbench", method, input),
      );
    const snapshot = await rpc("recovery.audit");
    expect(snapshot.records).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          agentId: interruptedId,
          turnId: `turn-${interruptedId}`,
          prompt: `Finish native work ${interruptedId}`,
          interruptedAt: Date.parse(at),
          status: "pending_confirm",
        }),
      ]),
    );
    expect(snapshot.records.some((record) => record.agentId === stoppedId)).toBe(false);
    expect(onStartTurn).not.toHaveBeenCalled();
    // A stop after startup discovery must still win over a pending recovery decision.
    const later = await daemon.daemon.agentStorage.get(stoppedLaterId);
    await daemon.daemon.agentStorage.upsert({ ...later!, lastTurnOutcome: "canceled" });
    const stopped = snapshot.records.find((record) => record.agentId === stoppedLaterId)!;
    expect(
      (await rpc("recovery.decide", { id: stopped.id, action: "resume" })).records.find(
        (record) => record.id === stopped.id,
      ),
    ).toMatchObject({ status: "skipped", reason: "user_stopped" });
    const record = snapshot.records.find((candidate) => candidate.agentId === interruptedId)!;
    expect((await daemon.daemon.agentStorage.get(interruptedId))?.workspaceId ?? null).toBe(
      record.workspaceId,
    );
    const projected = await createPaseoApi(client).agents.ref(interruptedId).refresh();
    expect(projected?.agent.workspaceId ?? null).toBe(record.workspaceId);
    const send = vi.fn<NativeWorkbenchLarkDependencies["send"]>(async () => ({
      messageId: "native-card",
      chatId: "handover",
    }));
    const patch = vi.fn<NativeWorkbenchLarkDependencies["patch"]>(async () => undefined);
    const invoke = vi.fn<NativeWorkbenchLarkDependencies["invoke"]>(
      async (pluginId, method, input) => client!.invokePluginRpc(pluginId, method, input),
    );
    const cards = new NativeWorkbenchLark(path.join(home, "card-e2e.json"), {
      bots: () => [
        { id: "b", appId: "app", fingerprint: "v1", enabled: true, owners: ["ou_owner"] },
      ],
      binding: async () => ({
        botId: "b",
        appId: "app",
        chatId: "handover",
        agentId: interruptedId,
        operatorOpenId: "ou_owner",
      }),
      source: async () => ({ source: "web", originalChatId: null }),
      send,
      patch,
      invoke,
    });
    const lark = nativeLarkConfigSchema.parse({ enabled: true, appId: "app" });
    await cards.sync(lark, [record]);
    const rendered = z
      .object({ body: z.object({ elements: z.array(z.record(z.string(), z.unknown())) }) })
      .parse(send.mock.calls[0]![1]);
    const buttons = z
      .object({
        columns: z.array(
          z.object({ elements: z.array(z.object({ value: z.record(z.string(), z.unknown()) })) }),
        ),
      })
      .parse(rendered.body.elements.at(-1));
    const action = {
      appId: "app",
      chatId: "handover",
      messageId: "native-card",
      userOpenId: "ou_owner",
      value: buttons.columns[0]!.elements[0]!.value,
      formValue: {},
    };
    expect((await cards.action("b", { ...action, userOpenId: "ou_intruder" })).toast.type).toBe(
      "error",
    );
    expect(invoke).not.toHaveBeenCalled();
    await Promise.all([
      cards.action("b", action),
      cards.action("b", action),
      rpc("recovery.decide", { id: record.id, action: "resume" }),
    ]);
    expect(
      (await rpc("recovery.get")).records.find((candidate) => candidate.id === record.id),
    ).toMatchObject({ status: "resumed", reason: null });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(send).toHaveBeenCalledTimes(1);
    await cards.sync(lark, (await rpc("recovery.get")).records);
    expect(JSON.stringify(patch.mock.calls.at(-1)![2])).toContain("resumed");
    const api = createPaseoApi(client);
    await api.agents.ref(interruptedId).waitForFinish(15_000);
    expect(onStartTurn).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(onStartTurn.mock.calls[0])).toContain(`恢复记录 ${record.id}`);
    const disk = recoverySnapshotSchema
      .pick({ config: true, records: true, auditError: true })
      .parse(JSON.parse(await readFile(path.join(data, "recovery.json"), "utf8")));
    expect(disk.records.find((candidate) => candidate.id === record.id)).toMatchObject({
      status: "resumed",
      decision: "human",
    });
    await client.reloadPlugin("agent-dock-workbench");
    expect(
      (await rpc("recovery.audit")).records.filter((candidate) => candidate.id === record.id),
    ).toHaveLength(1);
    expect(onStartTurn).toHaveBeenCalledTimes(1);
  } finally {
    await client?.close();
    await daemon?.close();
    if (daemon) await rm(daemon.staticDir, { recursive: true, force: true });
    await rm(root, { recursive: true, force: true });
  }
}, 90_000);
